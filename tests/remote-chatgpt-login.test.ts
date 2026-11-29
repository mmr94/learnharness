import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { privateAuthorizationPage, readAccessFile, runRemoteLogin, sshArguments, startSshTunnel, loginGateway, validateAuthorization, validateOrigin } from "../scripts/remote-chatgpt-login.mjs";
import { relayStreams, validRelayPort } from "../scripts/oauth-relay.mjs";

const ORIGIN = "https://owner.learning.example.invalid";
const ACTION = "/api/subscriptions/browser?id=00000000-0000-4000-8000-000000000001";
const SESSION = "__Host-lh-session=" + "s".repeat(43);
type PublicStatus = { available: boolean; pending: boolean; activeId: string | null; accounts: { id: string; connected: boolean; planEnabled: boolean }[] };
const loggedOut: PublicStatus = { available: true, pending: false, activeId: null, accounts: [] };
const pending = { ...loggedOut, pending: true };
const success = { ...loggedOut, activeId: "fixture", accounts: [{ id: "fixture", connected: true, planEnabled: true }] };

function authorization(overrides: Record<string, string> = {}) {
	const url = new URL("https://auth.openai.com/api/accounts/authorize");
	url.search = new URLSearchParams({ redirect_uri: "http://127.0.0.1:49123/auth/callback", response_type: "code", code_challenge_method: "S256", client_id: "dynamic_agent_client", state: "fixture-state", nonce: "fixture-nonce", code_challenge: "fixture-challenge", ...overrides }).toString();
	return url.href;
}

function fixture(settings: { poll?: typeof pending | typeof success; redirect?: string; action?: string; refusedPoll?: boolean; initial?: typeof loggedOut; abortOnReady?: AbortController } = {}) {
	const calls: { pathname: string; method?: string; headers: Headers; redirect?: RequestRedirect }[] = [];
	const observed: string[] = [];
	let time = 0;
	const dependencies = {
		loginGateway: async () => ({ cookie: SESSION, accountId: "owner", close: async () => { observed.push("gateway-close"); } }),
		fetch: async (input: URL, init: RequestInit) => {
			assert.equal(input.origin, ORIGIN, "Session cookie never leaves the intended app origin");
			calls.push({ pathname: input.pathname, method: init.method, headers: new Headers(init.headers), redirect: init.redirect });
			if (input.pathname.endsWith("/browser")) return new Response(null, { status: 303, headers: { location: settings.redirect ?? authorization() } });
			if (init.method === "POST") {
				assert.deepEqual(JSON.parse(String(init.body)), { providerId: "chatgpt", op: "login" });
				return Response.json({ browserAction: settings.action ?? ACTION, value: pending });
			}
			if (calls.length === 1) return Response.json({ chatgpt: settings.initial ?? loggedOut });
			if (settings.refusedPoll) return new Response("private server diagnostics must not escape", { status: 403 });
			return Response.json({ chatgpt: settings.poll ?? success });
		},
		startTunnel: async (options: { callbackPort: number; target: string; sshPort: number; container: string }) => {
			assert.equal(options.callbackPort, 49123); assert.equal(options.target, "mmr@163.172.111.35"); assert.equal(options.sshPort, 31292); assert.equal(options.container, "learnharness-user-owner");
			observed.push("tunnel"); return { alive: () => true, close: async () => { observed.push("close"); } };
		},
		present: async (url: string) => {
			assert.equal(new URL(url).origin, "https://auth.openai.com"); observed.push("present");
			return { file: "/private/fixture/connection.html", dispose: async () => { observed.push("dispose"); } };
		},
		notify: (value: { type: string; file: string }) => {
			assert.deepEqual(value, { type: "ready", file: "/private/fixture/connection.html" }); observed.push("ready"); settings.abortOnReady?.abort();
		},
		delay: async (ms: number) => { time += ms; }, now: () => time,
	};
	return { calls, observed, dependencies, options: { origin: ORIGIN, username: "fixture", password: "fixture-password", target: "mmr@163.172.111.35", sshPort: 31292, timeoutMs: 2000 } };
}

test("remote login uses app controls, account-scoped SSH stdio and private presentation; credentials stay server-owned", async () => {
	const f = fixture();
	assert.deepEqual(await runRemoteLogin(f.options, f.dependencies), { connected: true, alreadyConnected: false });
	assert.deepEqual(f.observed, ["tunnel", "present", "ready", "dispose", "close", "gateway-close"]);
	assert.equal(f.calls.length, 4);
	for (const call of f.calls) {
		assert.equal(call.redirect, "manual");
		assert.equal(call.headers.get("cookie"), SESSION);
		assert.equal(call.headers.get("origin"), ORIGIN);
		assert.equal(call.headers.get("sec-fetch-site"), "same-origin");
		assert.equal(call.headers.get("x-learnharness-subscriptions"), "1");
	}
});

test("an already connected plan does not create a new attempt or tunnel", async () => {
	const f = fixture({ initial: success });
	assert.deepEqual(await runRemoteLogin(f.options, f.dependencies), { connected: true, alreadyConnected: true });
	assert.equal(f.calls.length, 1); assert.deepEqual(f.observed, ["gateway-close"]);
});

test("an existing pending attempt belongs to its original caller", async () => {
	const f = fixture({ initial: pending });
	await assert.rejects(runRemoteLogin(f.options, f.dependencies), /déjà en cours/);
	assert.equal(f.calls.length, 1); assert.deepEqual(f.observed, ["gateway-close"]);
});

test("timeout closes local resources without cancelling another possible server attempt", async () => {
	const f = fixture({ poll: pending });
	await assert.rejects(runRemoteLogin(f.options, f.dependencies), /délai de connexion/);
	assert.deepEqual(f.observed.slice(-3), ["dispose", "close", "gateway-close"]);
	assert.equal(f.calls.filter(call => call.method === "POST").length, 1, "there is no unscoped cancel request");
});

test("abort closes the tunnel and removes the private page", async () => {
	const controller = new AbortController(); const f = fixture({ abortOnReady: controller });
	await assert.rejects(runRemoteLogin({ ...f.options, signal: controller.signal }, f.dependencies), /annulée/);
	assert.deepEqual(f.observed.slice(-3), ["dispose", "close", "gateway-close"]);
});

test("HTTP refusal closes resources and never surfaces remote diagnostic content", async () => {
	const f = fixture({ refusedPoll: true });
	await assert.rejects(runRemoteLogin(f.options, f.dependencies), error => {
		assert.match(String(error), /HTTP 403/); assert.doesNotMatch(String(error), /private server|fixture-password|__Host-lh-session/); return true;
	});
	assert.deepEqual(f.observed.slice(-3), ["dispose", "close", "gateway-close"]);
});

test("foreign browser actions and authorization redirects never receive site credentials", async () => {
	const action = fixture({ action: "https://attacker.invalid/api/subscriptions" });
	await assert.rejects(runRemoteLogin(action.options, action.dependencies), /Action de connexion invalide/);
	assert.equal(action.calls.length, 2); assert.deepEqual(action.observed, ["gateway-close"]);
	const redirect = fixture({ redirect: authorization().replace("auth.openai.com", "attacker.invalid") });
	await assert.rejects(runRemoteLogin(redirect.options, redirect.dependencies), /redirection OAuth/);
	assert.equal(redirect.calls.length, 3); assert.deepEqual(redirect.observed, ["gateway-close"]);
});

test("sign-in without plan permission is not presented as successful or silently routed to an API", async () => {
	const f = fixture({ poll: { ...success, accounts: [{ id: "fixture", connected: true, planEnabled: false }] } });
	await assert.rejects(runRemoteLogin(f.options, f.dependencies), /sans autorisation/);
	assert.equal(f.calls.filter(call => call.pathname !== "/api/subscriptions" && call.pathname !== "/api/subscriptions/browser").length, 0);
	assert.deepEqual(f.observed.slice(-3), ["dispose", "close", "gateway-close"]);
});

test("OAuth target validation rejects alternate hosts, duplicate state and non-loopback callbacks", () => {
	assert.equal(validateAuthorization(authorization()).callbackPort, 49123);
	for (const redirect_uri of ["http://localhost:49123/auth/callback", "http://127.0.0.1:49123/callback", "https://127.0.0.1:49123/auth/callback", "http://127.0.0.1:49123/auth/callback?x=1", "http://127.0.0.1:22/auth/callback", "http://10.0.0.1:49123/auth/callback"]) {
		assert.throws(() => validateAuthorization(authorization({ redirect_uri })), /redirection OAuth/);
	}
	assert.throws(() => validateAuthorization(authorization() + "&state=duplicate"), /redirection OAuth/);
	assert.throws(() => validateAuthorization(authorization({ code_challenge_method: "plain" })), /redirection OAuth/);
	assert.throws(() => validateOrigin("http://learning.example.invalid"), /origine HTTPS/);
	assert.throws(() => validateOrigin("https://user:password@learning.example.invalid"), /origine HTTPS/);
});

test("SSH argv enables strict noninteractive forwarding, without a remote command or shell interpolation", () => {
	const args = sshArguments("mmr@163.172.111.35", 31292, 49123, "learnharness-user-owner");
	assert.equal(args.at(-2), "mmr@163.172.111.35");
	assert.equal(args.at(-1), "docker exec -i learnharness-user-owner node /app/scripts/oauth-relay.mjs 49123");
	assert(args.includes("StrictHostKeyChecking=yes")); assert(args.includes("BatchMode=yes"));
	assert(!args.includes("-L"), "No temporary bridge listener or network forwarding is exposed");
	for (const target of ["-oProxyCommand=bad", "mmr@host; echo bad", "mmr@host $(bad)"]) assert.throws(() => sshArguments(target, 31292, 49123, "learnharness-user-owner"), /SSH ou conteneur invalides/);
});

test("private link is owner-only, contains no script, escapes URL attributes, and is removed", async () => {
	const page = await privateAuthorizationPage(authorization({ login_hint: 'fixture@example.invalid"<unsafe>' }));
	try {
		const body = await fs.readFile(page.file, "utf8"); const stat = await fs.stat(page.file); const dir = await fs.stat(path.dirname(page.file));
		if (process.platform !== "win32") { assert.equal(stat.mode & 0o777, 0o600); assert.equal(dir.mode & 0o777, 0o700); }
		assert.match(body, /no-referrer/); assert.match(body, /default-src 'none'/); assert.match(body, /rel="noreferrer noopener"/);
		assert.doesNotMatch(body, /<script|"<unsafe>/);
	} finally { await page.dispose(); }
	await assert.rejects(fs.stat(page.file), /ENOENT/);
});

test("access credentials are accepted only from a private regular JSON file and errors never echo contents", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lh-access-test-")); const file = path.join(dir, "access.json");
	try {
		await fs.writeFile(file, JSON.stringify({ url: ORIGIN, username: "fixture", password: "fixture-private-password" }), { mode: 0o600 });
		const access = await readAccessFile(file); assert.equal(access.origin, ORIGIN); assert.equal(access.username, "fixture"); assert.equal(access.password, "fixture-private-password"); assert.equal(Object.hasOwn(access, "authorization"), false);
		if (process.platform !== "win32") {
			await fs.chmod(file, 0o644);
			await assert.rejects(readAccessFile(file), error => { assert.doesNotMatch(String(error), /fixture-private-password/); return true; });
			await fs.chmod(file, 0o600);
		}
		const alias = path.join(dir, "alias"); await fs.symlink(file, alias);
		await assert.rejects(readAccessFile(alias), /insuffisamment protégé/);
	} finally { await fs.rm(dir, { recursive: true, force: true }); }
});


test("gateway login submits matching CSRF cookie/form and retains only the authenticated session in memory", async () => {
	const csrf = "c".repeat(43), token = "s".repeat(43), logoutCsrf = "l".repeat(43);
	const requests: { path: string; cookie: string | null; method: string; body: string }[] = [];
	const headersFor = (name: string, value: string) => ({ "set-cookie": `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Secure` });
	const fetch = async (input: URL, init: RequestInit) => {
		assert.equal(input.origin, ORIGIN); assert.equal(init.redirect, "manual");
		const headers = new Headers(init.headers); assert.equal(headers.get("authorization"), null);
		assert.equal(headers.get("origin"), ORIGIN); assert.equal(headers.get("sec-fetch-site"), "same-origin");
		requests.push({ path: input.pathname, cookie: headers.get("cookie"), method: init.method ?? "GET", body: String(init.body ?? "") });
		if (input.pathname === "/auth/login" && !init.method) return new Response(`<input type="hidden" name="csrfToken" value="${csrf}">`, { headers: headersFor("__Host-lh-login", csrf) });
		if (input.pathname === "/auth/login") {
			assert.equal(headers.get("cookie"), `__Host-lh-login=${csrf}`);
			assert.equal(headers.get("content-type"), "application/x-www-form-urlencoded");
			assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init.body))), { username: "fixture", password: "fixture-password", csrfToken: csrf, next: "/", lang: "fr" });
			return new Response("transition", { headers: headersFor("__Host-lh-session", token) });
		}
		assert.equal(headers.get("cookie"), `__Host-lh-session=${token}`);
		if (input.pathname === "/api/account") return Response.json({ id: "owner", username: "fixture" });
		if (input.pathname === "/auth/account") return new Response(`<input name="csrfToken" value="${logoutCsrf}">`);
		assert.equal(input.pathname, "/auth/logout"); assert.equal(new URLSearchParams(String(init.body)).get("csrfToken"), logoutCsrf);
		return new Response("signed out");
	};
	const session = await loginGateway({ origin: ORIGIN, username: "fixture", password: "fixture-password" }, { fetch });
	assert.equal(session.accountId, "owner"); assert.equal(session.cookie, `__Host-lh-session=${token}`);
	await session.close();
	assert.equal(requests.length, 5); assert.equal(requests.filter(request => request.body.includes("fixture-password")).length, 1);
});

test("gateway login rejects CSRF mismatch, insecure cookies and credential refusal without exposing responses", async () => {
	const csrf = "c".repeat(43);
	for (const mode of ["csrf", "cookie", "credentials"]) {
		let requests = 0;
		const fetch = async (_input: URL, init: RequestInit) => {
			requests++;
			if (init.method === "POST") return new Response("private authentication diagnostics", { status: 401 });
			return new Response(`<input name="csrfToken" value="${mode === "csrf" ? "x".repeat(43) : csrf}">`, { headers: { "set-cookie": `__Host-lh-login=${csrf}; Path=/; HttpOnly; SameSite=Lax${mode === "cookie" ? "" : "; Secure"}` } });
		};
		await assert.rejects(loginGateway({ origin: ORIGIN, username: "fixture", password: "fixture-password" }, { fetch }), error => {
			assert.doesNotMatch(String(error), /fixture-password|private authentication diagnostics/); return true;
		});
		assert.equal(requests, mode === "credentials" ? 2 : 1);
	}
});

async function unusedPort(): Promise<number> {
	const server = net.createServer();
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as net.AddressInfo).port;
	await new Promise<void>(resolve => server.close(() => resolve())); return port;
}

test("administrator SSH stdio callback preserves native HTTP Host and closes child processes", async () => {
	const callbackPort = await unusedPort();
	let observedHost = "", observedPath = "";
	const native = http.createServer((req, res) => {
		observedHost = req.headers.host ?? ""; observedPath = req.url ?? "";
		assert.equal(observedHost, `127.0.0.1:${callbackPort}`);
		res.writeHead(200, { "content-type": "text/plain", connection: "close" }); res.end("synthetic OAuth callback accepted");
	});
	await new Promise<void>(resolve => native.listen(0, "127.0.0.1", resolve));
	const nativePort = (native.address() as net.AddressInfo).port;
	const children: ReturnType<typeof spawn>[] = [];
	const tunnel = await startSshTunnel({ target: "mmr@163.172.111.35", sshPort: 31292, callbackPort, container: "learnharness-user-owner" }, {
		spawn: (command: string, args: string[], options: Record<string, unknown>) => {
			assert.equal(command, "ssh"); assert.equal(options.shell, false); assert.match(args.at(-1)!, /docker exec -i learnharness-user-owner/);
			// Only the SSH process transport is replaced. The real relay runs in
			// Node against a synthetic HTTP server, never a provider or Docker.
			const child = spawn(process.execPath, [path.resolve("scripts/oauth-relay.mjs"), String(nativePort)], { stdio: ["pipe", "pipe", "pipe"] }); children.push(child); return child;
		},
	});
	try {
		const response = await fetch(`http://127.0.0.1:${callbackPort}/auth/callback?code=fixture-code&state=fixture-state`, { signal: AbortSignal.timeout(5000) });
		assert.equal(response.status, 200); assert.equal(await response.text(), "synthetic OAuth callback accepted");
		assert.equal(observedPath, "/auth/callback?code=fixture-code&state=fixture-state");
	} finally {
		await tunnel.close(); await new Promise<void>(resolve => native.close(() => resolve()));
	}
	assert(children.every(child => child.exitCode !== null || child.signalCode !== null));
});

test("container relay enforces byte limits, deadline and abort without logging HTTP data", async () => {
	for (const mode of ["bytes", "deadline", "abort"]) {
		const input = new PassThrough(), output = new PassThrough(), socket = new PassThrough();
		const controller = new AbortController();
		const relay = relayStreams(49123, { input, output, maxBytes: 16, timeoutMs: 10, signal: controller.signal,
			connect(options: { host: string; port: number }) { assert.equal(options.host, "127.0.0.1"); assert.equal(options.port, 49123); return socket; },
		});
		if (mode === "bytes") input.end(Buffer.alloc(17, 97));
		if (mode === "abort") controller.abort();
		await assert.rejects(relay, /OAuth relay interrupted/);
		assert.equal(socket.destroyed, true); assert.equal(output.readableLength, 0);
		input.destroy(); output.destroy();
	}
	for (const value of ["49123; echo unsafe", 22, 65536, "-1", "127.0.0.1:49123"]) assert.throws(() => validRelayPort(value), /Invalid OAuth callback port/);
});

test("local callback listener admits at most four connections and closes every SSH child", async () => {
	const callbackPort = await unusedPort();
	let spawned = 0, closed = 0;
	const fakeSpawn = () => {
		spawned++;
		const child = Object.assign(new EventEmitter(), {
			stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
			exitCode: null as number | null, signalCode: null as string | null,
			kill(signal: string) { if (this.signalCode) return true; this.signalCode = signal; queueMicrotask(() => { closed++; child.emit("close", 0); }); return true; },
		});
		return child;
	};
	const tunnel = await startSshTunnel({ target: "mmr@163.172.111.35", sshPort: 31292, callbackPort, container: "learnharness-user-owner" }, { spawn: fakeSpawn });
	const clients: net.Socket[] = [];
	try {
		for (let index = 0; index < 4; index++) await new Promise<void>((resolve, reject) => {
			const client = net.connect({ host: "127.0.0.1", port: callbackPort }); clients.push(client); client.once("connect", resolve); client.once("error", reject);
		});
		await new Promise<void>((resolve, reject) => {
			const extra = net.connect({ host: "127.0.0.1", port: callbackPort }); clients.push(extra); extra.once("close", () => resolve()); extra.once("error", reject);
		});
		assert.equal(spawned, 4);
	} finally { await tunnel.close(); for (const client of clients) client.destroy(); }
	assert.equal(closed, 4); assert.equal(tunnel.alive(), false);
});
