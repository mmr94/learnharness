/** Real compiled LearnHarness + native records + a keyless loopback fixture.
 * All mutable state and raw evidence remain under the OS temporary directory. */
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { probeEnv } from "./smoke-demo-runtime.mjs";
import { createMobileModelServer } from "./mobile-qa-model-server.mjs";

const repository = path.resolve(import.meta.dirname, "..");

async function freePort() {
	const listener = net.createServer();
	await new Promise((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
	const port = listener.address().port;
	await new Promise(resolve => listener.close(resolve)); return port;
}

function privateFile(file, content) { fs.writeFileSync(file, content, { mode: 0o600 }); }

function networkFence(file, deniedFile) {
	privateFile(file, [
		'import net from "node:net";', 'import dns from "node:dns";', 'import fs from "node:fs";', 'import {syncBuiltinESMExports} from "node:module";',
		'const original = net.Socket.prototype.connect;', 'const local = new Set(["localhost","127.0.0.1","::1","[::1]"]);',
		'const deny = host => { fs.appendFileSync(' + JSON.stringify(deniedFile) + ',JSON.stringify({host:String(host).slice(0,255)})+"\\n",{mode:0o600}); throw new Error("Mobile QA forbids external network access"); };',
		'for(const method of ["lookup","resolve","resolve4","resolve6"]){const old=dns[method];dns[method]=function(host,...args){if(!local.has(String(host).toLowerCase()))deny(host);return old.call(this,host,...args);};}',
		'const oldLookup=dns.promises.lookup;dns.promises.lookup=async function(host,...args){if(!local.has(String(host).toLowerCase()))deny(host);return oldLookup.call(this,host,...args);};',
		'net.Socket.prototype.connect=function(...args){const first=Array.isArray(args[0])?args[0][0]:args[0];if(typeof first==="string"&&!/^\\d+$/.test(first))return original.apply(this,args);const options=first&&typeof first==="object"?first:null;const host=String(options?.host??(typeof args[1]==="string"?args[1]:"localhost")).toLowerCase();if(options?.path)return original.apply(this,args);if(!local.has(host))deny(host);return original.apply(this,args);};',
		'syncBuiltinESMExports();',
	].join("\n"));
}

async function stop(child) {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	await new Promise(resolve => {
		const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, 3000);
		child.once("exit", () => { clearTimeout(timer); resolve(); }); child.kill("SIGTERM");
	});
}

/**
 * @param {{ payload?: string; taskRoot?: string; port?: number; coachDemo?: boolean }} [options]
 * @returns {Promise<import("../tests/mobile-e2e/types.ts").MobileQaRuntime>}
 */
export async function createMobileQaRuntime({ payload, taskRoot, port: selectedPort, coachDemo = false } = {}) {
	assert(payload && taskRoot, "Mobile QA needs a relocated payload and private task directory.");
	const directory = fs.mkdtempSync(path.join(taskRoot, "case-")); fs.chmodSync(directory, 0o700);
	const profile = path.join(directory, "profile");
	const clean = probeEnv(process.env, profile);
	for (const key of ["LH_ACCOUNT_ID", "LH_ACCOUNT_AUTHORITY_FILE", "LH_ACCOUNT_STATUS_DIR", "LH_DESKTOP_API_SECRET", "LH_DESKTOP_SERVER"]) delete clean[key];
	const denied = path.join(directory, "network-denied.jsonl"), preload = path.join(directory, "network-fence.mjs"); networkFence(preload, denied);
	const seedModule = pathToFileURL(path.join(repository, coachDemo ? "tests/mobile-e2e/coach-demo.ts" : "tests/mobile-e2e/seed.ts")).href;
	const seed = spawnSync(process.execPath, [...(coachDemo ? ["--import", preload] : []), "--import", "tsx", "--input-type=module", "-e", 'const seed=await import(' + JSON.stringify(seedModule) + '); console.log(JSON.stringify(await seed.seedMobileProfile(process.argv[1])));', profile], { cwd: repository, env: clean, encoding: "utf8", timeout: 30000, maxBuffer: 128 * 1024 });
	assert.equal(seed.status, 0, "Synthetic profile seed failed: " + (seed.stderr ?? ""));
	const manifest = JSON.parse(seed.stdout.trim());
	manifest.models = { strong: "qa-strong", cheap: "qa-cheap", vision: "qa-vision", alternative: "qa-alternative" }; manifest.decks = [];
	const modelServer = await createMobileModelServer();
	const port = selectedPort ?? await freePort(); const origin = "http://127.0.0.1:" + port;
	const authorityFile = path.join(profile, ".env.authority.json");
	const refresh = () => { const at = Date.now(); privateFile(authorityFile + ".tmp", JSON.stringify({ schemaVersion: 1, id: "mobile-qa", authorityHash: "a".repeat(64), enabled: true, issuedAt: at, expiresAt: at + 30000 })); fs.renameSync(authorityFile + ".tmp", authorityFile); };
	refresh(); const authorityTimer = setInterval(refresh, 5000);
	let tail = ""; const log = fs.openSync(path.join(directory, "server.log"), "w", 0o600);
	const child = spawn(process.execPath, ["--import", preload, path.join(payload, "server.js")], { cwd: payload, env: { ...clean, NEXT_TELEMETRY_DISABLED: "1", PORT: String(port), HOSTNAME: "127.0.0.1", LH_ALLOWED_HOSTS: "localhost,127.0.0.1", LH_ACCOUNT_ID: "mobile-qa", LH_ACCOUNT_AUTHORITY_FILE: authorityFile }, stdio: ["ignore", "pipe", "pipe"] });
	for (const stream of [child.stdout, child.stderr]) stream.on("data", bytes => { fs.writeSync(log, bytes); tail = (tail + bytes.toString()).slice(-16000); });
	let closed = false;
	const close = async () => {
		if (closed) return; closed = true; clearInterval(authorityTimer); await stop(child); await modelServer.close(); fs.closeSync(log);
		const deniedCalls = fs.existsSync(denied) ? fs.readFileSync(denied, "utf8") : "";
		assert.equal(deniedCalls, "", "The isolated app attempted external network access; inspect its private evidence.");
	};
	/** @param {string} route @param {import("../tests/mobile-e2e/types.ts").MobileQaRequestOptions} [options] */
	const request = async (route, { method = "GET", body, expected = 200, headers = {} } = {}) => {
		assert(route.startsWith("/") && !route.startsWith("//"), "QA requests stay on their own local app.");
		const response = await fetch(origin + route, { method, redirect: "manual", signal: AbortSignal.timeout(20000), headers: { accept: "application/json", ...(method === "GET" ? {} : { "content-type": "application/json", "x-learnharness-study": "1", origin, "sec-fetch-site": "same-origin" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
		if (response.status !== expected) assert.equal(response.status, expected, method + " " + route + ": " + (await response.text()).slice(0, 2000) + "\n" + tail);
		return response;
	};
	try {
		let ready = false;
		for (let attempt = 0; attempt < 80; attempt++) {
			if (child.exitCode !== null || child.signalCode !== null) throw new Error("Mobile QA app exited before readiness.\n" + tail);
			try { if ((await fetch(origin + "/api/settings", { signal: AbortSignal.timeout(1000) })).ok) { ready = true; break; } } catch { /* bounded readiness */ }
			await new Promise(resolve => setTimeout(resolve, 250));
		}
		assert(ready, "Mobile QA app did not become ready.\n" + tail);
		for (const id of ["flashcards", "drawing-pad", "rich-code-blocks"]) await request("/api/plugins/" + id, { method: "PUT", body: { enabled: true } });
		const diagrams = await (await request("/api/plugins/rich-code-blocks/call", { method: "POST", body: { operation: "set-family", input: { family: "technicalDiagrams", enabled: true } } })).json();
		assert.equal(diagrams.result.technicalDiagrams, true);
		const custom = await request("/api/custom-provider"); const etag = custom.headers.get("etag"); assert(etag);
		await request("/api/custom-provider", { method: "POST", headers: { "if-match": etag }, body: { baseUrl: modelServer.origin + "/v1", authMode: "keyless" } });
		await request("/api/settings/models", { method: "PUT", body: Object.fromEntries(["strong", "cheap", "vision"].map(role => [role, { model: { provider: "custom", id: manifest.models[role] } }])) });
		if (coachDemo) {
			const plan = await (await request("/api/study/coach")).json();
			assert(plan.tasks.length && plan.concepts.some(item => item.attempts > 0), "Expected live coach exercises and a previous attempt in the compiled app.");
			const reminders = "/api/study/reminders";
			const before = await (await request(reminders)).json();
			await request(reminders + "/preferences", { method: "PUT", body: {
				expectedRevision: before.preferencesRevision,
				preferences: { ...before.preferences, enabled: false, showConcept: true },
			} });
			const saved = await (await request(reminders)).json();
			assert.equal(saved.preferences.showConcept, true);
			assert.equal(saved.preferences.enabled, false);
			assert.equal(saved.devices.length, 0);
			assert.equal(saved.pendingCount, 0);
		}
		for (let deckIndex = 0; !coachDemo && deckIndex < 3; deckIndex++) {
			const name = "Validation mobile — paquet " + (deckIndex + 1) + " — Mesures électriques et raisonnement sur des circuits à plusieurs références";
			const call = async (operation, input) => (await (await request("/api/plugins/flashcards/call", { method: "POST", body: { operation, input } })).json()).result;
			const deck = await call("create-deck", { name, requestId: "qa_deck_" + deckIndex }); manifest.decks.push({ deckId: deck.deckId, name });
			for (let item = 0; item < 2; item++) {
				const card = await call("create-card", { deckId: deck.deckId, name: "Mesure " + (item + 1) + " — comparer le potentiel de deux points du circuit", question: "Quels points choisir pour mesurer la tension, et comment justifier ce choix ?", answer: "Choisir deux points, une référence et préciser le sens. Cette réponse synthétique sert au contrôle de la mise en page.", requestId: "qa_card_" + deckIndex + "_" + item });
				await call("create-cue", { propositionId: card.propositionId, question: "Comment interpréter une mesure négative après inversion des sondes ?", answer: "La référence et le sens de comparaison sont inversés.", requestId: "qa_cue_" + deckIndex + "_" + item });
			}
		}
		privateFile(path.join(directory, "manifest.json"), JSON.stringify({ origin, manifest, profile, modelOrigin: modelServer.origin }, null, 2));
		return { origin, manifest, artifactsDirectory: directory, request, close };
	} catch (error) { await close(); throw error; }
}

export function prepareMobileQaPayload(source = path.join(repository, ".next/standalone")) {
	assert(fs.existsSync(path.join(source, "server.js")), "Build the standalone first: npm run build && node scripts/build-server.mjs");
	const taskRoot = fs.mkdtempSync(path.join(os.tmpdir(), "learnharness-mobile-qa-")); fs.chmodSync(taskRoot, 0o700);
	const payload = path.join(taskRoot, "standalone"); fs.cpSync(source, payload, { recursive: true, verbatimSymlinks: true });
	return { taskRoot, payload };
}
