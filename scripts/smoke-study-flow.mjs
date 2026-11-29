/** Exercise the compiled study routes against two temporary profiles. No model
 * or Push endpoint is contacted. --hold keeps the synthetic first profile open
 * for browser inspection until SIGINT/SIGTERM, then removes the fixture. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { probeEnv } from "./smoke-demo-runtime.mjs";

const root = path.resolve(import.meta.dirname, "..");
const flags = process.argv.slice(2);
const hold = flags.includes("--hold");
const standaloneIndex = flags.indexOf("--standalone");
const sourceStandalone = path.resolve(standaloneIndex < 0 ? path.join(root, ".next", "standalone") : flags[standaloneIndex + 1] ?? "");
assert(flags.every((value, index) => value === "--hold" || value === "--standalone" || standaloneIndex >= 0 && index === standaloneIndex + 1), "Usage: node scripts/smoke-study-flow.mjs [--standalone directory] [--hold]");
assert(fs.existsSync(path.join(sourceStandalone, ".next", "server", "app", "study", "page.js")), "The study standalone has not been built. Run npm run build and node scripts/build-server.mjs first.");

const taskRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-compiled-qa-"));
const payload = path.join(taskRoot, "standalone");
const children = [];
let refreshAuthority;

function freePort() {
	return new Promise((resolve, reject) => {
		const listener = net.createServer(); listener.once("error", reject);
		listener.listen(0, "127.0.0.1", () => { const address = listener.address(); assert(address && typeof address !== "string"); listener.close(() => resolve(address.port)); });
	});
}

function environment(profile) {
	const clean = probeEnv(process.env, profile);
	delete clean.LH_ACCOUNT_ID; delete clean.LH_ACCOUNT_AUTHORITY_FILE; delete clean.LH_ACCOUNT_STATUS_DIR;
	return { ...clean, NEXT_TELEMETRY_DISABLED: "1", LH_ALLOWED_HOSTS: "localhost,127.0.0.1" };
}

async function stop(child) {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	await new Promise(resolve => {
		const timeout = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); resolve(); }, 3000);
		child.once("exit", () => { clearTimeout(timeout); resolve(); }); child.kill("SIGTERM");
	});
}

function networkFence(file, deniedFile) {
	fs.writeFileSync(file, [
		'import net from "node:net";',
		'import dns from "node:dns";',
		'import fs from "node:fs";',
		'import {syncBuiltinESMExports} from "node:module";',
		'const original = net.Socket.prototype.connect;',
		'const local = new Set(["localhost","127.0.0.1","::1","[::1]"]);',
		'const deny = host => { fs.appendFileSync(' + JSON.stringify(deniedFile) + ',JSON.stringify({host:String(host).slice(0,255)})+"\\n",{mode:0o600}); throw new Error("Study smoke forbids external network access"); };',
		'for (const method of ["lookup","resolve","resolve4","resolve6"]) { const originalDNS=dns[method]; dns[method]=function(host,...args){ if(!local.has(String(host).toLowerCase())) deny(host); return originalDNS.call(this,host,...args); }; }',
		'const originalLookup=dns.promises.lookup; dns.promises.lookup=async function(host,...args){ if(!local.has(String(host).toLowerCase())) deny(host); return originalLookup.call(this,host,...args); };',
		'net.Socket.prototype.connect = function(...args) {',
		' const first = Array.isArray(args[0]) ? args[0][0] : args[0];',
		' if (typeof first === "string" && !/^\\d+$/.test(first)) return original.apply(this,args);',
		' const options = first && typeof first === "object" ? first : null;',
		' const host = String(options?.host ?? (typeof args[1] === "string" ? args[1] : "localhost")).toLowerCase();',
		' if (options?.path) return original.apply(this,args);',
		' if (!local.has(host)) deny(host);',
		' return original.apply(this,args);',
		'};',
		'syncBuiltinESMExports();',
	].join("\n"), { mode: 0o600 });
}

async function launch(profile, extraEnv = {}) {
	const port = await freePort(), origin = "http://127.0.0.1:" + port;
	const denied = path.join(profile, ".network-denied.jsonl"), preload = path.join(profile, "network-fence.mjs");
	networkFence(preload, denied);
	let tail = "";
	const child = spawn(process.execPath, ["--import", preload, path.join(payload, "server.js")], {
		cwd: payload, env: { ...environment(profile), ...extraEnv, PORT: String(port), HOSTNAME: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"],
	});
	children.push(child);
	for (const stream of [child.stdout, child.stderr]) stream.on("data", bytes => { tail = (tail + bytes.toString()).slice(-16_000); });
	const request = async (route, { method = "GET", body, expected = 200, headers = {} } = {}) => {
		const response = await fetch(origin + route, { method, signal: AbortSignal.timeout(20_000), redirect: "manual",
			headers: { Accept: "application/json", ...(method === "GET" ? {} : { "Content-Type": "application/json", "x-learnharness-study": "1", Origin: origin }), ...headers },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		if (response.status !== expected) {
			const details = (await response.text()).slice(0, 2000);
			assert.equal(response.status, expected, method + " " + route + " → " + response.status + "\n" + details + "\n" + tail);
		}
		return response;
	};
	for (let attempt = 0; attempt < 60; attempt++) {
		if (child.exitCode !== null || child.signalCode !== null) throw new Error("Compiled study server exited before readiness.\n" + tail);
		try { const response = await fetch(origin + "/api/settings", { signal: AbortSignal.timeout(1000) }); if (response.ok) return { child, origin, port, request, denied }; } catch { /* Wait for its listener. */ }
		await new Promise(resolve => setTimeout(resolve, 250));
	}
	throw new Error("Compiled study server did not become ready.\n" + tail);
}

async function main() {
	// Relative links remain inside the relocated payload; missing packages
	// cannot silently resolve upward into the development checkout.
	fs.cpSync(sourceStandalone, payload, { recursive: true, verbatimSymlinks: true });
	const profileA = path.join(taskRoot, "profile-a"), profileB = path.join(taskRoot, "profile-b");
	const helper = pathToFileURL(path.join(root, "tests", "helpers", "study-flow-fixture.ts")).href;
	const seedCode = 'const helper=await import(' + JSON.stringify(helper) + '); console.log(JSON.stringify(await helper.seedStudyFlowBrowserProfile(process.argv[1])));';
	const seeded = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", seedCode, profileA], {
		cwd: root, env: environment(profileA), encoding: "utf8", timeout: 30_000, maxBuffer: 128 * 1024,
	});
	assert.equal(seeded.status, 0, "Offline fixture seed failed: " + (seeded.stderr ?? ""));
	const manifest = JSON.parse(seeded.stdout.trim());
	fs.mkdirSync(profileB, { mode: 0o700 }); fs.writeFileSync(path.join(profileB, "auth.json"), "{}\n", { mode: 0o600 });
	const authorityFile = path.join(profileB, ".env.authority.json");
	const refresh = () => { const at = Date.now(); fs.writeFileSync(authorityFile + ".tmp", JSON.stringify({ schemaVersion: 1, id: "qa-b", authorityHash: "a".repeat(64), enabled: true, issuedAt: at, expiresAt: at + 30_000 }), { mode: 0o600 }); fs.renameSync(authorityFile + ".tmp", authorityFile); };
	refresh(); refreshAuthority = setInterval(refresh, 5000);
	const a = await launch(profileA), b = await launch(profileB, { LH_ACCOUNT_ID: "qa-b", LH_ACCOUNT_AUTHORITY_FILE: authorityFile });
	await a.request("/api/plugins/flashcards", { method: "PUT", body: { enabled: true } });
	await b.request("/api/plugins/flashcards", { method: "PUT", body: { enabled: true } });
	for (const route of ["/study", "/review", manifest.paths.sheet, manifest.paths.source]) {
		const response = await a.request(route); assert.match(response.headers.get("content-type") ?? "", /text\/html/);
		assert(!((await response.text()).includes("Attempted to call")), route + " must render across the real Next boundary.");
	}
	const source = await (await a.request("/api/study/sources?chatId=" + manifest.chatId)).json();
	assert.equal(source.chatId, manifest.chatId); assert(source.nodes.some(node => node.hasEvidence));
	const sheet = await (await a.request("/api/study/sheets/" + manifest.sheetId)).json(); assert.equal(sheet.sourceStatus, "current");
	const cards = await (await a.request("/api/study/sheets/" + manifest.sheetId + "/cards")).json(); assert.equal(cards.status, "ready"); assert.equal(cards.importedCards, 2);
	const readiness = await (await a.request("/api/study/readiness?sheetId=" + manifest.sheetId)).json(); assert.equal(readiness.newAvailable, 2);
	await b.request("/api/study/sheets/" + manifest.sheetId, { expected: 404 });
	await b.request("/api/study/sources?chatId=" + manifest.chatId, { expected: 404 });
	const other = await (await b.request("/api/study/sheets")).json(); assert.equal(other.total, 0);
	const vapid = await (await b.request("/api/study/reminders/key")).json(); assert.equal(Buffer.from(vapid.publicKey, "base64url").length, 65);
	assert.deepEqual(Object.keys(vapid), ["publicKey"], "Compiled key generation exposes no private signing material.");
	const prefs = await (await b.request("/api/study/reminders")).json(); assert.equal(prefs.preferences.enabled, false); assert.equal(prefs.devices.length, 0);
	let review = await (await a.request("/api/study/reviews", { method: "POST", body: { budgetMinutes: 3, sheetId: manifest.sheetId, requestId: "compiled_review" } })).json();
	const act = async (action, extra = {}) => {
		review = await (await a.request("/api/study/reviews/" + review.id + "/actions", { method: "POST", body: { action, expectedRevision: review.revision, requestId: "compiled_" + action, ...extra } })).json();
		return review;
	};
	await act("next"); assert(review.current); assert.match(review.current.propositionId, /^manual:/); assert.equal(review.current.answer, undefined);
	await act("reveal"); assert(review.current.answer);
	const ratingBody = { action: "rate", expectedRevision: review.revision, requestId: "compiled_rate", rating: 3 };
	review = await (await a.request("/api/study/reviews/" + review.id + "/actions", { method: "POST", body: ratingBody })).json();
	assert.equal(review.counts.reviewed, 1);
	const replay = await (await a.request("/api/study/reviews/" + review.id + "/actions", { method: "POST", body: ratingBody })).json(); assert.equal(replay.counts.reviewed, 1);
	await act("finish"); assert.equal(review.status, "completed");
	const worker = await a.request("/learning-sw.js"); assert.match(worker.headers.get("content-type") ?? "", /javascript/);
	const workerSource = await worker.text(); assert(!/addEventListener\s*\(\s*["']fetch/.test(workerSource));
	for (const server of [a, b]) assert(!fs.existsSync(server.denied) || fs.statSync(server.denied).size === 0, "Compiled study code must not attempt an external request.");
	await stop(b.child); clearInterval(refreshAuthority); refreshAuthority = undefined;
	const output = { pid: process.pid, temporaryRoot: taskRoot, origin: a.origin, manifestFile: path.join(taskRoot, "manifest.json"),
		libraryUrl: a.origin + manifest.paths.library, sheetUrl: a.origin + manifest.paths.sheet, reviewUrl: a.origin + manifest.paths.review, sourceUrl: a.origin + manifest.paths.source };
	fs.writeFileSync(output.manifestFile, JSON.stringify(output, null, 2), { mode: 0o600 });
	console.log("[study-smoke] compiled pages, native recall, idempotent rating, profile isolation and VAPID generation passed; zero external requests");
	if (hold) {
		console.log(JSON.stringify(output));
		await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
	}
}

try { await main(); }
finally { clearInterval(refreshAuthority); await Promise.all(children.map(stop)); fs.rmSync(taskRoot, { recursive: true, force: true }); }
