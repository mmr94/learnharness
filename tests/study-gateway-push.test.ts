import assert from "node:assert/strict";
import fs from "node:fs";
import http, { type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { accountAuthorityHash, createAccountStore, hashPassword, writePrivateJson } from "../gateway/accounts.mjs";
import { createAccountLeasePublisher, ACCOUNT_LEASE_FILENAME, ACCOUNT_LEASE_REFRESH_MS, ACCOUNT_LEASE_TTL_MS } from "../gateway/account-leases.mjs";
import { createGateway } from "../gateway/server.mjs";
import { createSessionStore } from "../gateway/sessions.mjs";

const HASH = `scrypt$65536$8$1$${Buffer.alloc(16, 3).toString("base64url")}$${Buffer.alloc(64, 5).toString("base64url")}`;
const account = (id = "alpha", upstreamPort = 4200) => ({ id, username: `user-${id}`, passwordHash: HASH, enabled: true, sessionVersion: 1, upstreamPort });
function temporary(t: TestContext) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-gateway-"));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	return directory;
}
function fixture(t: TestContext, initial = [account()]) {
	const directory = temporary(t);
	const file = path.join(directory, "users.json");
	writePrivateJson(file, { version: 1, users: initial });
	const accounts = createAccountStore(file);
	const root = path.join(directory, "account-status");
	let time = 1_000;
	const publisher = createAccountLeasePublisher({ directory: root, accounts, now: () => time });
	t.after(() => publisher.stop());
	const lease = (id = "alpha") => JSON.parse(fs.readFileSync(path.join(root, id, ACCOUNT_LEASE_FILENAME), "utf8"));
	return { directory, file, root, accounts, publisher, lease, setTime: (next: number) => { time = next; } };
}

test("leases contain only their own current authority, with private directories and a bounded lifetime", t => {
	const f = fixture(t, [account(), account("beta", 4201)]);
	assert.equal(f.publisher.refresh(), 2);
	for (const [id, user] of [["alpha", account()], ["beta", account("beta", 4201)]] as const) {
		assert.deepEqual(f.lease(id), { schemaVersion: 1, id, authorityHash: accountAuthorityHash(user), enabled: true, issuedAt: 1_000, expiresAt: 1_000 + ACCOUNT_LEASE_TTL_MS });
		const body = fs.readFileSync(path.join(f.root, id, ACCOUNT_LEASE_FILENAME), "utf8");
		for (const field of ["passwordHash", "scrypt$", "username", "upstreamPort", "sessionVersion"]) assert(!body.includes(field), field);
		if (process.platform !== "win32") {
			assert.equal(fs.statSync(path.join(f.root, id)).mode & 0o777, 0o700);
			assert.equal(fs.statSync(path.join(f.root, id, ACCOUNT_LEASE_FILENAME)).mode & 0o777, 0o600);
		}
	}
	assert.notEqual(f.lease().authorityHash, f.lease("beta").authorityHash);
	assert.deepEqual(fs.readdirSync(path.join(f.root, "alpha")), [ACCOUNT_LEASE_FILENAME], "atomic temporaries are not retained");
});

test("fresh registry edits replace the lease, and disabled or reset authorities cannot retain their previous hash", t => {
	const f = fixture(t);
	f.publisher.refresh();
	const original = f.lease();
	f.accounts.setEnabled("alpha", false);
	f.setTime(6_000);
	f.publisher.refresh();
	assert.equal(f.lease().enabled, false);
	assert.notEqual(f.lease().authorityHash, original.authorityHash);
	f.accounts.setEnabled("alpha", true);
	const registry = f.accounts.read();
	registry.users[0]!.passwordHash = `scrypt$65536$8$1$${Buffer.alloc(16, 7).toString("base64url")}$${Buffer.alloc(64, 9).toString("base64url")}`;
	writePrivateJson(f.file, registry);
	f.setTime(11_000);
	f.publisher.refresh();
	assert.equal(f.lease().enabled, true);
	assert.notEqual(f.lease().authorityHash, original.authorityHash);
	assert.equal(f.lease().issuedAt, 11_000);
});

test("a malformed, unavailable or unsafe registry never renews a previously valid lease", t => {
	const f = fixture(t);
	f.publisher.refresh();
	const previous = fs.readFileSync(path.join(f.root, "alpha", ACCOUNT_LEASE_FILENAME), "utf8");
	f.setTime(6_000);
	fs.writeFileSync(f.file, "{malformed");
	assert.throws(() => f.publisher.refresh());
	assert.equal(fs.readFileSync(path.join(f.root, "alpha", ACCOUNT_LEASE_FILENAME), "utf8"), previous);
	writePrivateJson(f.file, { version: 1, users: [account(), { ...account("beta", 4201), id: "../outside" }] });
	assert.throws(() => f.publisher.refresh());
	assert.equal(fs.readFileSync(path.join(f.root, "alpha", ACCOUNT_LEASE_FILENAME), "utf8"), previous);
	assert.equal(fs.existsSync(path.join(f.directory, "outside")), false);
	fs.unlinkSync(f.file);
	assert.throws(() => f.publisher.refresh());
	assert.equal(fs.readFileSync(path.join(f.root, "alpha", ACCOUNT_LEASE_FILENAME), "utf8"), previous);
});

test("removed accounts are not refreshed or silently re-created", t => {
	const f = fixture(t);
	f.publisher.refresh();
	const previous = f.lease();
	writePrivateJson(f.file, { version: 1, users: [] });
	f.setTime(60_000);
	assert.equal(f.publisher.refresh(), 0);
	assert.deepEqual(f.lease(), previous);
	assert(previous.expiresAt < 60_000, "consumers must treat the old authority as expired");
});

test("publication refuses a symlink root, per-user directory or target without touching its destination", t => {
	const f = fixture(t);
	const outside = path.join(f.directory, "outside");
	fs.mkdirSync(outside, { mode: 0o700 });
	const rootAlias = path.join(f.directory, "root-alias");
	fs.symlinkSync(outside, rootAlias, "dir");
	assert.throws(() => createAccountLeasePublisher({ directory: rootAlias, accounts: f.accounts }));
	fs.symlinkSync(outside, path.join(f.root, "alpha"), "dir");
	assert.throws(() => f.publisher.refresh());
	assert.deepEqual(fs.readdirSync(outside), []);
	fs.unlinkSync(path.join(f.root, "alpha"));
	fs.mkdirSync(path.join(f.root, "alpha"), { mode: 0o700 });
	const protectedFile = path.join(outside, "protected.json");
	fs.writeFileSync(protectedFile, "private-fixture", { mode: 0o600 });
	fs.symlinkSync(protectedFile, path.join(f.root, "alpha", ACCOUNT_LEASE_FILENAME));
	assert.throws(() => f.publisher.refresh());
	assert.equal(fs.readFileSync(protectedFile, "utf8"), "private-fixture");
});

test("publication refuses an exposed lease root", { skip: process.platform === "win32" }, t => {
	const directory = temporary(t), root = path.join(directory, "leases");
	fs.mkdirSync(root, { mode: 0o777 }); fs.chmodSync(root, 0o777);
	assert.throws(() => createAccountLeasePublisher({ directory: root, accounts: { read: () => ({ version: 1, users: [] }) } }));
});

test("publication rejects invalid clocks instead of extending an authority indefinitely", t => {
	const directory = temporary(t);
	for (const now of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER]) {
		const publisher = createAccountLeasePublisher({ directory: path.join(directory, `clock-${String(now)}`), accounts: { read: () => ({ version: 1, users: [account()] }) }, now: () => now });
		assert.throws(() => publisher.refresh());
	}
});

test("the publisher refreshes from fresh input, fails closed and stops with its lifecycle", t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const directory = temporary(t);
	let time = 1_000, fail = false, failures = 0;
	const root = path.join(directory, "leases");
	const publisher = createAccountLeasePublisher({ directory: root, accounts: { read: () => { if (fail) throw Error("fixture registry unavailable"); return { version: 1, users: [account()] }; } }, now: () => time, onError: () => { failures++; } });
	t.after(() => publisher.stop());
	const read = () => JSON.parse(fs.readFileSync(path.join(root, "alpha", ACCOUNT_LEASE_FILENAME), "utf8"));
	publisher.start(); publisher.start();
	assert.equal(read().issuedAt, 1_000);
	time = 6_000; t.mock.timers.tick(ACCOUNT_LEASE_REFRESH_MS);
	assert.equal(read().issuedAt, 6_000);
	fail = true; time = 11_000; t.mock.timers.tick(ACCOUNT_LEASE_REFRESH_MS);
	assert.equal(failures, 1);
	assert.equal(read().issuedAt, 6_000);
	publisher.stop(); fail = false; time = 16_000; t.mock.timers.tick(ACCOUNT_LEASE_REFRESH_MS);
	assert.equal(read().issuedAt, 6_000);
});

const ORIGIN = "https://learning.example.test";
const HOST = "alpha.learning.example.test";
const WORKER = "self.addEventListener('push', () => {}); // trusted fixture only\n";
const PASSWORD = "gateway-fixture-only-password";
const listen = (server: Server, port = 0) => new Promise<number>((resolve, reject) => {
	server.once("error", reject);
	server.listen(port, "127.0.0.1", () => { server.removeListener("error", reject); resolve((server.address() as { port: number }).port); });
});
const close = async (server: Server) => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); };
async function gatewayFixture(t: TestContext, { withLogin = false } = {}) {
	const directory = temporary(t), publicDirectory = path.join(directory, "public");
	fs.mkdirSync(publicDirectory, { mode: 0o700 });
	fs.writeFileSync(path.join(publicDirectory, "learning-sw.js"), WORKER);
	let forwarded = 0;
	const upstream = http.createServer((_req, res) => {
		forwarded++;
		res.setHeader("Service-Worker-Allowed", "/"); res.setHeader("Access-Control-Allow-Origin", "*");
		res.end("runtime must not supply the trusted worker");
	});
	let backendPort = 0;
	for (let port = 4200; port <= 4299; port++) {
		try { backendPort = await listen(upstream, port); break; }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error; }
	}
	assert(backendPort);
	t.after(() => close(upstream));
	const usersFile = path.join(directory, "users.json"), sessionsFile = path.join(directory, "sessions.json");
	const user = { ...account("alpha", backendPort), passwordHash: withLogin ? await hashPassword(PASSWORD) : HASH };
	writePrivateJson(usersFile, { version: 1, users: [user] });
	const session = createSessionStore(sessionsFile).createSession(user);
	const gateway = await createGateway({ publicOrigin: ORIGIN, usersFile, sessionsFile, publicDirectory });
	const port = await listen(gateway);
	t.after(() => close(gateway));
	const request = (route: string, options: { method?: string; host?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
		const outgoing = http.request({ hostname: "127.0.0.1", port, path: route, method: options.method ?? "GET", headers: { Host: options.host ?? HOST, ...options.headers } }, incoming => {
			const chunks: Buffer[] = [];
			incoming.on("data", chunk => chunks.push(chunk));
			incoming.once("end", () => resolve({ status: incoming.statusCode ?? 500, headers: incoming.headers, body: Buffer.concat(chunks).toString("utf8") }));
			incoming.once("error", reject);
		});
		outgoing.once("error", reject); outgoing.end(options.body);
	});
	const login = async (host = HOST, previousCookie = "") => {
		const page = await request("/auth/login", { host });
		const csrfToken = parseHTML(page.body).document.querySelector('[name="csrfToken"]')!.getAttribute("value")!;
		const csrfCookie = (page.headers["set-cookie"] ?? []).map(value => value.split(";")[0]).join("; ");
		return request("/auth/login", {
			host, method: "POST",
			headers: { Origin: `https://${host}`, Cookie: [csrfCookie, previousCookie].filter(Boolean).join("; "), "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ username: user.username, password: PASSWORD, csrfToken, next: "/review", lang: "fr" }).toString(),
		});
	};
	return { directory, publicDirectory, request, login, cookie: `__Host-lh-session=${session.token}`, forwarded: () => forwarded };
}

function assertScopedCleanup(body: string, expectedDestination: string) {
	const { document } = parseHTML(body);
	const script = document.querySelector("script[nonce]")!;
	assert(script, "the committed transition retains its nonce-protected cleanup");
	const local = new Map([["lh:account-draft", "old"], ["lh.review-device", "old"], ["other-product", "keep"]]);
	const session = new Map([["lh.openingPrompt", "old"], ["unrelated", "keep"]]);
	const storage = (values: Map<string, string>) => ({
		get length() { return values.size; }, key(index: number) { return [...values.keys()][index] ?? null; },
		removeItem(key: string) { values.delete(key); }, setItem(key: string, value: string) { values.set(key, value); },
	});
	const messages: unknown[] = [];
	let destination = "", unregisterCalls = 0;
	class Channel {
		constructor(readonly name: string) { assert.equal(name, "lh-account-session"); }
		postMessage(message: unknown) { messages.push(message); }
		close() {}
	}
	runInNewContext(script.textContent!, { window: {
		localStorage: storage(local), sessionStorage: storage(session), BroadcastChannel: Channel,
		location: { replace(value: string) { destination = value; } },
		navigator: { serviceWorker: { getRegistrations() { unregisterCalls++; throw Error("cleanup must not touch registrations"); } } },
	} });
	assert.deepEqual([...local], [["other-product", "keep"]]);
	assert.deepEqual([...session], [["unrelated", "keep"]]);
	assert.equal(JSON.stringify(messages), JSON.stringify([{ type: "session-changed" }]));
	assert.equal(destination, expectedDestination);
	assert.equal(unregisterCalls, 0);
}

function hardenedSessionCookie(headers: http.IncomingHttpHeaders) {
	const cookie = (headers["set-cookie"] ?? []).find(value => value.startsWith("__Host-lh-session="));
	assert(cookie);
	for (const attribute of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/"]) assert(cookie.includes(attribute), attribute);
	assert.doesNotMatch(cookie, /;\s*Domain=/i);
	return cookie.split(";")[0]!;
}

test("direct reauthentication preserves worker storage while rotating the origin-bound session and purging app-owned drafts", async t => {
	const f = await gatewayFixture(t, { withLogin: true });
	const before = await f.request("/learning-sw.js", { headers: { "Service-Worker": "script" } });
	assert.equal(before.status, 200);
	const signedIn = await f.login(HOST, f.cookie);
	assert.equal(signedIn.status, 200);
	assert.equal(signedIn.headers["referrer-policy"], "strict-origin");
	assert.equal(signedIn.headers["clear-site-data"], '"cache"', "reauthentication must not clear the registration or browser push subscription");
	assert.equal(signedIn.headers["cache-control"], "no-store, private");
	assertScopedCleanup(signedIn.body, "/review");
	const cookie = hardenedSessionCookie(signedIn.headers);
	assert.notEqual(cookie, f.cookie);
	assert.equal((await f.request("/api/account", { headers: { Cookie: f.cookie } })).status, 401);
	const accountResponse = await f.request("/api/account", { headers: { Cookie: cookie } });
	assert.equal(accountResponse.status, 200);
	assert.equal(JSON.parse(accountResponse.body).id, "alpha");
	assert.equal((await f.request("/api/account", { host: "beta.learning.example.test", headers: { Cookie: cookie } })).status, 401);
	assert.equal((await f.request("/api/account", { headers: { Cookie: cookie, Origin: "https://beta.learning.example.test" } })).status, 403);
	const after = await f.request("/learning-sw.js", { headers: { Cookie: cookie, "Service-Worker": "script" } });
	assert.equal(after.status, 200); assert.equal(after.body, before.body); assert.equal(after.body, WORKER);
	assert.equal((await f.request("/other-sw.js", { headers: { Cookie: cookie, "Service-Worker": "script" } })).status, 403);
	assert.equal(f.forwarded(), 0);
});

test("portal handoff preserves trusted worker storage and retains one-use, cookie and origin boundaries", async t => {
	const f = await gatewayFixture(t, { withLogin: true });
	const central = await f.login("learning.example.test");
	assert.equal(central.status, 200);
	assert.equal(central.headers["referrer-policy"], "strict-origin", "the cross-origin handoff form must retain its central Origin");
	assert.equal(central.headers["clear-site-data"], undefined, "the portal does not clear the tenant origin");
	const ticket = parseHTML(central.body).document.querySelector('[name="ticket"]')!.getAttribute("value")!;
	const handoff = () => f.request("/auth/handoff", {
		method: "POST", headers: { Cookie: f.cookie, Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ ticket, lang: "fr" }).toString(),
	});
	const accepted = await handoff();
	assert.equal(accepted.status, 200);
	assert.equal(accepted.headers["referrer-policy"], "strict-origin");
	assert.equal(accepted.headers["clear-site-data"], '"cache"');
	assert.equal(accepted.headers["cache-control"], "no-store, private");
	assertScopedCleanup(accepted.body, "/review");
	const cookie = hardenedSessionCookie(accepted.headers);
	assert.equal((await f.request("/api/account", { headers: { Cookie: f.cookie } })).status, 401);
	assert.equal((await f.request("/api/account", { headers: { Cookie: cookie } })).status, 200);
	assert.equal((await f.request("/api/account", { host: "learning.example.test", headers: { Cookie: cookie } })).status, 401);
	assert.equal((await f.request("/api/account", { host: "beta.learning.example.test", headers: { Cookie: cookie } })).status, 401);
	const replay = await handoff();
	assert.equal(replay.status, 401); assert.equal(replay.headers["set-cookie"], undefined);
	const worker = await f.request("/learning-sw.js", { headers: { Cookie: cookie, "Service-Worker": "script" } });
	assert.equal(worker.status, 200); assert.equal(worker.body, WORKER);
	assert.equal(f.forwarded(), 0);
});

test("native account forms retain an exact Origin without accepting opaque, missing or cross-site origins", async t => {
	const f = await gatewayFixture(t, { withLogin: true });
	const page = await f.request("/auth/login");
	assert.equal(page.status, 200);
	assert.equal(page.headers["referrer-policy"], "strict-origin");
	const csrfToken = parseHTML(page.body).document.querySelector('[name="csrfToken"]')!.getAttribute("value")!;
	const csrfCookie = (page.headers["set-cookie"] ?? []).map(value => value.split(";")[0]).join("; ");
	const body = new URLSearchParams({ username: "user-alpha", password: PASSWORD, csrfToken }).toString();
	const rejectedLoginHeaders: Record<string, string>[] = [{ Origin: "null", "Sec-Fetch-Site": "same-origin" }, { "Sec-Fetch-Site": "same-origin" }, { Origin: "https://unrelated.invalid", "Sec-Fetch-Site": "same-origin" }, { Origin: `https://${HOST}`, "Sec-Fetch-Site": "cross-site" }];
	for (const extra of rejectedLoginHeaders) {
		assert.equal((await f.request("/auth/login", { method: "POST", headers: { Cookie: csrfCookie, "Content-Type": "application/x-www-form-urlencoded", ...extra }, body })).status, 403);
	}
	const accountPage = await f.request("/auth/account", { headers: { Cookie: f.cookie } });
	assert.equal(accountPage.status, 200);
	assert.equal(accountPage.headers["referrer-policy"], "strict-origin");
	const privateData = await f.request("/api/account", { headers: { Cookie: f.cookie } });
	assert.equal(privateData.headers["referrer-policy"], "no-referrer", "private JSON keeps the stricter policy");
	const worker = await f.request("/learning-sw.js", { headers: { "Service-Worker": "script" } });
	assert.equal(worker.headers["referrer-policy"], "no-referrer");
	const central = await f.login("learning.example.test");
	const ticket = parseHTML(central.body).document.querySelector('[name="ticket"]')!.getAttribute("value")!;
	const transferBody = new URLSearchParams({ ticket }).toString();
	for (const extra of [{ Origin: "null", "Sec-Fetch-Site": "same-site" }, { Origin: ORIGIN, "Sec-Fetch-Site": "cross-site" }, { Origin: `https://${HOST}`, "Sec-Fetch-Site": "same-origin" }]) {
		assert.equal((await f.request("/auth/handoff", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...extra }, body: transferBody })).status, 403);
	}
	assert.equal((await f.request("/auth/handoff", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN, "Sec-Fetch-Site": "same-site" }, body: transferBody })).status, 200, "rejected origins must not consume the legitimate ticket");
	assert.equal(f.forwarded(), 0);
});

test("explicit sign-out still clears browser storage and revokes the session while leaving only the immutable worker endpoint public", async t => {
	const f = await gatewayFixture(t);
	const page = await f.request("/auth/account", { headers: { Cookie: f.cookie } });
	const csrfToken = parseHTML(page.body).document.querySelector('[name="csrfToken"]')!.getAttribute("value")!;
	const signedOut = await f.request("/auth/logout", {
		method: "POST", headers: { Cookie: f.cookie, Origin: `https://${HOST}`, "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ csrfToken }).toString(),
	});
	assert.equal(signedOut.status, 200);
	assert.equal(signedOut.headers["clear-site-data"], '"cache", "storage"');
	assert.equal(signedOut.headers["cache-control"], "no-store, private");
	const clearingCookie = hardenedSessionCookie(signedOut.headers);
	assert.equal(clearingCookie, "__Host-lh-session=");
	assert((signedOut.headers["set-cookie"] ?? []).some(cookie => cookie.includes("Max-Age=0")));
	assertScopedCleanup(signedOut.body, "/auth/login");
	assert.equal((await f.request("/api/account", { headers: { Cookie: f.cookie } })).status, 401);
	const worker = await f.request("/learning-sw.js", { headers: { "Service-Worker": "script" } });
	assert.equal(worker.status, 200); assert.equal(worker.body, WORKER);
	assert.equal(f.forwarded(), 0);
});

test("only the exact gateway-owned worker is public, cache-revalidated and allowed at the root scope", async t => {
	const f = await gatewayFixture(t);
	for (const host of [HOST, "learning.example.test"]) {
		const response = await f.request("/learning-sw.js", { host, headers: { "Service-Worker": "script" } });
		assert.equal(response.status, 200);
		assert.equal(response.body, WORKER);
		assert.match(String(response.headers["content-type"]), /^application\/javascript/);
		assert.equal(response.headers["cache-control"], "no-cache");
		assert.equal(response.headers["service-worker-allowed"], "/");
		assert.equal(response.headers["cross-origin-resource-policy"], "same-origin");
		assert.match(String(response.headers["content-security-policy"]), /connect-src 'none'/);
		assert.equal(response.headers["set-cookie"], undefined);
	}
	const head = await f.request("/learning-sw.js", { method: "HEAD" });
	assert.equal(head.status, 200); assert.equal(head.body, "");
	assert.equal(head.headers["content-length"], String(Buffer.byteLength(WORKER)));
	assert.equal(f.forwarded(), 0);
	assert(fs.existsSync(path.join(f.directory, "account-status", "alpha", ACCOUNT_LEASE_FILENAME)), "gateway startup publishes its own account lease");
});

test("alternate worker scripts and path aliases never reach a runtime, even with a valid session", async t => {
	const f = await gatewayFixture(t);
	for (const route of ["/api/settings", "/api/plugins/example/assets/worker.js", "/other-sw.js", "/learning-sw.js?cache=1", "/%6cearning-sw.js", "/sub/../learning-sw.js", "/./learning-sw.js", "/learning-sw.js/", "/learning-sw.js#fragment"]) {
		const response = await f.request(route, { headers: { Cookie: f.cookie, "Service-Worker": "script" } });
		assert.equal(response.status, 403, route);
		assert.equal(response.headers["cache-control"], "no-store, private");
		assert.equal(response.headers["service-worker-allowed"], undefined);
	}
	assert.equal((await f.request("/api/settings", { headers: { Cookie: f.cookie, "Sec-Fetch-Dest": "serviceworker" } })).status, 403);
	assert.equal((await f.request("/learning-sw.js", { headers: { "Service-Worker": "script, script" } })).status, 403);
	assert.equal((await f.request("/learning-sw.js", { method: "POST", headers: { "Service-Worker": "script", Origin: `https://${HOST}` } })).status, 403);
	assert.equal(f.forwarded(), 0);
});

test("the worker exception leaves private API authentication, cache protection and runtime header filtering intact", async t => {
	const f = await gatewayFixture(t);
	const anonymous = await f.request("/api/settings");
	assert.equal(anonymous.status, 401);
	assert.equal(anonymous.headers["cache-control"], "no-store, private");
	const privateResponse = await f.request("/api/settings", { headers: { Cookie: f.cookie } });
	assert.equal(privateResponse.status, 200);
	assert.equal(privateResponse.headers["cache-control"], "no-store, private");
	assert.equal(privateResponse.headers["service-worker-allowed"], undefined);
	assert.equal(privateResponse.headers["access-control-allow-origin"], undefined);
	assert.equal((await f.request("/api/settings", { headers: { Cookie: f.cookie, Origin: "https://beta.learning.example.test" } })).status, 403);
	assert.equal((await f.request("/learning-sw.js", { host: "unrelated.invalid", headers: { "Service-Worker": "script" } })).status, 403);
});

test("missing, symlinked and oversized trusted worker assets fail closed without proxy fallback", async t => {
	const f = await gatewayFixture(t);
	const file = path.join(f.publicDirectory, "learning-sw.js");
	fs.unlinkSync(file);
	assert.equal((await f.request("/learning-sw.js")).status, 503);
	const secret = path.join(f.directory, "private-fixture");
	fs.writeFileSync(secret, "fixture-never-returned"); fs.symlinkSync(secret, file);
	const symlinked = await f.request("/learning-sw.js");
	assert.equal(symlinked.status, 503); assert(!symlinked.body.includes("fixture-never-returned"));
	fs.unlinkSync(file); fs.writeFileSync(file, Buffer.alloc(256 * 1024 + 1));
	assert.equal((await f.request("/learning-sw.js")).status, 503);
	assert.equal(f.forwarded(), 0);
});
