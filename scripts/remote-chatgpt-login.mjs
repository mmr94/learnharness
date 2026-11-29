#!/usr/bin/env node
/** Forward the app-owned OAuth callback; never read or transfer provider tokens.
 * An administrator bridges the selected private runtime through SSH stdio. */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import { Transform } from "node:stream";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const DEFAULT_ACCESS = path.resolve(import.meta.dirname, "../.env.deployment-access");
const DEFAULT_TARGET = "mmr@163.172.111.35";
const DEFAULT_PORT = 31292;
const AUTH_ORIGIN = "https://auth.openai.com";
const MAX_WAIT = 175_000; // Native OAuth attempt expires after three minutes.

function safeError(message) { return new Error(message); }
function abortCheck(signal) {
	if (signal?.aborted) throw safeError("Connexion annulée. Le tunnel local a été fermé.");
}

export function validateOrigin(value) {
	let url;
	try { url = new URL(value); } catch { throw safeError("URL LearnHarness invalide."); }
	if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
		throw safeError("L’URL LearnHarness doit être une origine HTTPS sans identifiants, chemin ni paramètres.");
	}
	return url.origin;
}

/** Treat authorization URLs as private: returning sign-in may carry an ID hint. */
export function validateAuthorization(value) {
	let url, callback;
	try {
		if (typeof value !== "string" || value.length > 32768) throw new Error();
		url = new URL(value);
		for (const key of ["redirect_uri", "state", "nonce", "client_id", "code_challenge", "code_challenge_method", "response_type"]) {
			if (url.searchParams.getAll(key).length !== 1) throw new Error();
		}
		callback = new URL(url.searchParams.get("redirect_uri"));
	} catch { throw safeError("La redirection OAuth reçue est invalide."); }
	if (url.origin !== AUTH_ORIGIN || url.pathname !== "/api/accounts/authorize" || url.username || url.password || url.hash
		|| url.searchParams.get("response_type") !== "code" || url.searchParams.get("code_challenge_method") !== "S256"
		|| !["state", "nonce", "client_id", "code_challenge"].every(key => url.searchParams.get(key))
		|| callback.protocol !== "http:" || callback.hostname !== "127.0.0.1" || callback.pathname !== "/auth/callback"
		|| callback.username || callback.password || callback.search || callback.hash
		|| !/^\d+$/.test(callback.port) || Number(callback.port) < 1024 || Number(callback.port) > 65535) {
		throw safeError("La redirection OAuth ne correspond pas au fournisseur et au callback loopback attendus.");
	}
	return { authorizationUrl: url.href, callbackPort: Number(callback.port) };
}

export async function readAccessFile(file) {
	try {
		const stat = await fs.lstat(file);
		if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16_384
			|| (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())))) throw new Error();
		const access = JSON.parse(await fs.readFile(file, "utf8"));
		const origin = validateOrigin(access.url);
		if (typeof access.username !== "string" || !access.username || /[:\r\n\0]/.test(access.username)
			|| typeof access.password !== "string" || !access.password || /[\r\n\0]/.test(access.password)) throw new Error();
		return { origin, username: access.username, password: access.password };
	} catch { throw safeError("Fichier d’accès absent, invalide ou insuffisamment protégé. Utilisez le fichier JSON privé du déploiement, mode 0600."); }
}

const SESSION_COOKIE = "__Host-lh-session";
const LOGIN_COOKIE = "__Host-lh-login";
const MAX_CALLBACK_BYTES = 64 * 1024;
const MAX_CALLBACK_CONNECTIONS = 4;
const CALLBACK_TIMEOUT_MS = 35_000;

function cookieFrom(response, name) {
	const entries = response.headers.getSetCookie();
	const matches = entries.filter(value => value.startsWith(`${name}=`));
	if (matches.length !== 1) throw safeError("La passerelle n’a pas fourni le cookie sécurisé attendu.");
	const [pair, ...attributes] = matches[0].split(";");
	const flags = attributes.map(value => value.trim().toLowerCase());
	if (!new RegExp(`^${name}=[A-Za-z0-9_-]{43}$`).test(pair) || !flags.includes("secure") || !flags.includes("httponly")
		|| !flags.includes("path=/") || !flags.includes("samesite=lax") || flags.some(value => value.startsWith("domain="))) {
		throw safeError("Le cookie de la passerelle ne respecte pas les protections attendues.");
	}
	return pair;
}

async function boundedText(response, maxBytes = 128 * 1024) {
	if (Number(response.headers.get("content-length")) > maxBytes) throw safeError("La réponse de connexion dépasse la limite autorisée.");
	const reader = response.body?.getReader();
	if (!reader) return "";
	let total = 0; const chunks = [];
	try {
		for (;;) {
			const part = await reader.read(); if (part.done) break;
			total += part.value.length;
			if (total > maxBytes) { await reader.cancel(); throw safeError("La réponse de connexion dépasse la limite autorisée."); }
			chunks.push(part.value);
		}
	} finally { reader.releaseLock(); }
	return Buffer.concat(chunks).toString("utf8");
}

function csrfIn(body) {
	const matches = [...body.matchAll(/name=["']csrfToken["']\s+value=["']([A-Za-z0-9_-]{43})["']/g)];
	if (matches.length !== 1) throw safeError("Le formulaire sécurisé de connexion est invalide.");
	return matches[0][1];
}

/** Session cookie stays only in this process. No persistent cookie jar. */
export async function loginGateway(options, dependencies = {}) {
	const request = dependencies.fetch ?? globalThis.fetch;
	const origin = validateOrigin(options.origin);
	if (typeof options.username !== "string" || !options.username || options.username.length > 128
		|| typeof options.password !== "string" || !options.password || options.password.length > 1024) throw safeError("Identifiants d’accès à la passerelle manquants ou invalides.");
	const send = async (route, { cookie, form } = {}) => {
		abortCheck(options.signal);
		try {
			return await request(new URL(route, origin), { redirect: "manual", ...(form ? { method: "POST", body: new URLSearchParams(form).toString() } : {}),
				headers: { origin, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}), ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
				signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
		} catch { abortCheck(options.signal); throw safeError("La passerelle d’accès est injoignable."); }
	};
	const form = await send("/auth/login");
	if (form.status !== 200) throw safeError(`La passerelle a refusé la préparation de connexion (HTTP ${form.status}).`);
	const loginCookie = cookieFrom(form, LOGIN_COOKIE);
	const csrfToken = csrfIn(await boundedText(form));
	if (loginCookie !== `${LOGIN_COOKIE}=${csrfToken}`) throw safeError("Le formulaire et son cookie de protection ne correspondent pas.");
	const loggedIn = await send("/auth/login", { cookie: loginCookie, form: { username: options.username, password: options.password, csrfToken, next: "/", lang: "fr" } });
	if (loggedIn.status !== 200) throw safeError(`Connexion à la passerelle refusée (HTTP ${loggedIn.status}). Vérifiez les identifiants sans multiplier les tentatives.`);
	const cookie = cookieFrom(loggedIn, SESSION_COOKIE);
	await loggedIn.body?.cancel();
	const close = async () => {
		// Revoke this helper's session only; never another browser's session.
		try {
			const page = await send("/auth/account", { cookie });
			if (page.status !== 200) return;
			const csrfToken = csrfIn(await boundedText(page));
			const result = await send("/auth/logout", { cookie, form: { csrfToken, lang: "fr" } });
			await result.body?.cancel();
		} catch { /* Unshared helper sessions otherwise expire server-side. */ }
	};
	try {
		const accountResponse = await send("/api/account", { cookie });
		if (accountResponse.status !== 200) throw safeError("La passerelle n’a pas confirmé le compte connecté.");
		let account;
		try { account = JSON.parse(await boundedText(accountResponse, 16 * 1024)); } catch { throw safeError("Compte de passerelle invalide."); }
		if (typeof account?.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(account.id) || account.username !== options.username
			|| new URL(origin).hostname.split(".")[0] !== account.id) throw safeError("Le compte connecté ne correspond pas à l’utilisateur et à son origine privée.");
		return { cookie, accountId: account.id, close };
	} catch (error) { await close(); throw error; }

}

export function sshArguments(target, sshPort, callbackPort, container) {
	if (typeof target !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(target)
		|| !Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535
		|| !Number.isInteger(callbackPort) || callbackPort < 1024 || callbackPort > 65535
		|| typeof container !== "string" || !/^learnharness-user-[a-z0-9][a-z0-9-]{0,62}$/.test(container)) throw safeError("Paramètres SSH ou conteneur invalides.");
	// OpenSSH joins the remote command through a shell. Every interpolated
	// command word is restricted above to alphanumeric/dash or a numeric port.
	return ["-T", "-p", String(sshPort), "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
		"-o", "ConnectTimeout=10", "-o", "ControlMaster=no", "-o", "ControlPath=none",
		"-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2", target,
		`docker exec -i ${container} node /app/scripts/oauth-relay.mjs ${callbackPort}`];
}

function byteLimit(limit = MAX_CALLBACK_BYTES) {
	let bytes = 0;
	return new Transform({ transform(chunk, _encoding, callback) { bytes += chunk.length; callback(bytes > limit ? safeError("Callback trop volumineux.") : null, chunk); } });
}

/** Only a local TCP listener is opened. Each callback uses an administrator's
 * SSH command to relay bytes into the selected container's own loopback. */
export async function startSshTunnel({ target, sshPort, callbackPort, container, signal = undefined }, dependencies = {}) {
	abortCheck(signal);
	const args = sshArguments(target, sshPort, callbackPort, container);
	const spawnSsh = dependencies.spawn ?? spawn;
	const active = new Set(), children = new Set(); let closed = false, failed = false;
	const server = net.createServer({ allowHalfOpen: true }, socket => {
		if (closed || active.size >= MAX_CALLBACK_CONNECTIONS) { socket.destroy(); return; }
		const child = spawnSsh("ssh", args, { shell: false, stdio: ["pipe", "pipe", "pipe"] });
		children.add(child);
		const requestLimit = byteLimit(), responseLimit = byteLimit();
		const link = { socket, child, timer: undefined };
		active.add(link);
		const finish = () => {
			clearTimeout(link.timer); requestLimit.destroy(); responseLimit.destroy(); socket.destroy();
			child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
			active.delete(link);
		};
		const fail = () => { failed = true; finish(); };
		for (const stream of [socket, child.stdin, child.stdout, child.stderr, requestLimit, responseLimit]) stream.on("error", fail);
		child.once("error", fail);
		child.once("close", code => { children.delete(child); if (code !== 0 && !closed) failed = true; finish(); });
		socket.once("close", finish);
		child.stderr.resume(); // Never log callback bytes, cookies, codes or SSH diagnostics.
		socket.pipe(requestLimit).pipe(child.stdin);
		child.stdout.pipe(responseLimit).pipe(socket);
		link.timer = setTimeout(fail, CALLBACK_TIMEOUT_MS);
	});
	const close = async () => {
		if (closed) return; closed = true;
		for (const { socket, timer } of active) { clearTimeout(timer); socket.destroy(); }
		for (const child of children) child.kill("SIGTERM");
		await new Promise(resolve => server.close(() => resolve()));
		if (children.size) await Promise.race([Promise.all([...children].map(child => new Promise(resolve => child.once("close", resolve)))), delay(1000)]);
		for (const child of children) child.kill("SIGKILL");
		active.clear();
	};
	try {
		await new Promise((resolve, reject) => { server.once("error", reject); server.listen(callbackPort, "127.0.0.1", resolve); });
		return { close, alive: () => !closed && !failed && server.listening };
	} catch { await close(); throw safeError("Le port de callback est déjà occupé ou inaccessible sur ce Mac. Annulez la tentative dans Fournisseurs puis réessayez."); }
}

const html = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export async function privateAuthorizationPage(authorizationUrl) {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "learnharness-signin-"));
	await fs.chmod(directory, 0o700);
	const file = path.join(directory, "connexion-chatgpt.html");
	try {
		await fs.writeFile(file, `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'"><title>Connexion LearnHarness</title><h1>Connecter LearnHarness à ChatGPT</h1><p>Gardez le terminal ouvert puis continuez dans votre navigateur. Choisissez votre compte et vérifiez l’autorisation d’utiliser votre forfait. Aucun appel de modèle n’est lancé par cet outil.</p><p><a href="${html(authorizationUrl)}" rel="noreferrer noopener">Continuer avec ChatGPT</a></p><p>Ce lien est privé et expire après trois minutes. Ne le partagez pas.</p></html>`, { mode: 0o600, flag: "wx" });
		return { file, dispose: () => fs.rm(directory, { recursive: true, force: true }) };
	} catch { await fs.rm(directory, { recursive: true, force: true }); throw safeError("Impossible de préparer le lien privé de connexion."); }
}

function connected(status) {
	return status?.accounts?.some(account => account.id === status.activeId && account.connected === true && account.planEnabled === true) === true;
}

/** Injectable transports keep regression tests wholly synthetic. No model call. */
export async function runRemoteLogin(options, dependencies = {}) {
	const request = dependencies.fetch ?? globalThis.fetch;
	const startTunnel = dependencies.startTunnel ?? startSshTunnel;
	const present = dependencies.present ?? privateAuthorizationPage;
	const wait = dependencies.delay ?? (ms => delay(ms, undefined, { signal: options.signal }));
	const now = dependencies.now ?? Date.now;
	const notify = dependencies.notify ?? (() => {});
	const origin = validateOrigin(options.origin);
	let tunnel, page, gateway;
	const send = async (route, command) => {
		abortCheck(options.signal);
		const url = new URL(route, origin);
		if (url.origin !== origin || !/^\/api\/subscriptions(?:\/browser\?id=[0-9a-f-]{36})?$/.test(url.pathname + url.search)) throw safeError("Action de connexion invalide.");
		try {
			return await request(url, { redirect: "manual", ...(command ? { method: "POST", body: JSON.stringify(command) } : {}),
				headers: { cookie: gateway.cookie, origin, "sec-fetch-site": "same-origin", "x-learnharness-subscriptions": "1", "content-type": "application/json" },
				signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
		} catch { abortCheck(options.signal); throw safeError("Le serveur LearnHarness est injoignable. Aucune connexion API de secours n’a été utilisée."); }
	};
	const json = async response => {
		if (!response.ok) throw safeError(`Le contrôle de connexion a été refusé (HTTP ${response.status}). Vérifiez HTTPS, l’accès privé et la configuration du proxy.`);
		try { return await response.json(); } catch { throw safeError("Réponse de connexion LearnHarness invalide."); }
	};
	try {
		gateway = await (dependencies.loginGateway ?? loginGateway)(options, { fetch: request });
		const initial = (await json(await send("/api/subscriptions"))).chatgpt;
		if (connected(initial)) return { connected: true, alreadyConnected: true };
		if (initial?.pending) throw safeError("Une connexion est déjà en cours. Terminez-la ou annulez-la dans Fournisseurs avant de relancer cet outil.");
		if (initial?.available !== true) throw safeError("La connexion ChatGPT n’est pas disponible sur ce serveur.");
		const startedAt = now();
		const login = await json(await send("/api/subscriptions", { providerId: "chatgpt", op: "login" }));
		if (!login?.browserAction || login?.value?.pending !== true) throw safeError("LearnHarness n’a pas pu démarrer la connexion. Réessayez depuis Fournisseurs.");
		const redirected = await send(login.browserAction);
		if (redirected.status !== 303) throw safeError("L’action de connexion a expiré ou a été refusée. Annulez dans Fournisseurs puis réessayez.");
		const auth = validateAuthorization(redirected.headers.get("location"));
		tunnel = await startTunnel({ target: options.target ?? DEFAULT_TARGET, sshPort: options.sshPort ?? DEFAULT_PORT, callbackPort: auth.callbackPort, container: `learnharness-user-${gateway.accountId}`, signal: options.signal });
		page = await present(auth.authorizationUrl);
		notify({ type: "ready", file: page.file });
		while (now() - startedAt < (options.timeoutMs ?? MAX_WAIT)) {
			abortCheck(options.signal);
			if (!tunnel.alive()) throw safeError("Le tunnel SSH s’est fermé avant la fin de la connexion.");
			const status = (await json(await send("/api/subscriptions"))).chatgpt;
			if (connected(status)) return { connected: true, alreadyConnected: false };
			if (status?.pending !== true) throw safeError("La connexion est terminée sans autorisation d’utiliser le forfait ChatGPT. Vérifiez le compte, les autorisations et les limites affichées dans Fournisseurs.");
			await wait(1000);
		}
		throw safeError("Le délai de connexion est écoulé. Annulez la tentative dans Fournisseurs, puis relancez l’outil.");
	} finally {
		try { await page?.dispose(); } finally { try { await tunnel?.close(); } finally { await gateway?.close(); } }
	}
}

async function main(args) {
	if (args.includes("--help")) {
		console.log("Usage: node scripts/remote-chatgpt-login.mjs [--access-file /chemin/prive.json]\nCrée un relais callback par SSH administrateur vers mmr@163.172.111.35:31292 et crée un lien HTML privé à ouvrir manuellement. Aucun token fournisseur n’est lu, transféré ou affiché.");
		return;
	}
	if (args.length !== 0 && (args.length !== 2 || args[0] !== "--access-file")) throw safeError("Option invalide. Utilisez --help.");
	const access = await readAccessFile(args[1] ? path.resolve(args[1]) : DEFAULT_ACCESS);
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.once("SIGINT", stop); process.once("SIGTERM", stop);
	try {
		const result = await runRemoteLogin({ ...access, signal: controller.signal }, { notify(event) {
			if (event.type === "ready") console.log(`Ouvrez ce fichier privé dans votre navigateur (gardez ce terminal ouvert) :\n${event.file}`);
		} });
		console.log(result.alreadyConnected ? "ChatGPT est déjà connecté avec l’autorisation d’utiliser le forfait." : "ChatGPT est connecté. Le tunnel et le lien temporaire ont été supprimés. Choisissez ensuite vos modèles dans LearnHarness.");
	} finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
	main(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : "La connexion a échoué."); process.exitCode = 1; });
}
