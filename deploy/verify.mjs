/** HTTPS/edge/runtime checks only. Never invokes a model or prints credentials. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readAccessFile, loginGateway } from "../scripts/remote-chatgpt-login.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const credentialsFile = path.join(root, ".env.deployment-access");
const mode = fs.statSync(credentialsFile).mode & 0o777;
assert.equal(mode, 0o600, "The private access file must have mode 0600.");
const access = await readAccessFile(credentialsFile);
assert.equal(access.origin, "https://owner.learning.mimtech.fr");
assert.equal(access.username, "mmr");
let session;
const request = (route, { authenticated = false, ...options } = {}) => fetch(access.origin + route, {
	...options,
	redirect: "manual",
	signal: AbortSignal.timeout(15000),
	headers: { ...(authenticated ? { cookie: session.cookie } : {}), ...options.headers },
});
assert.equal((await request("/")).status, 303, "Anonymous pages redirect to sign-in.");
for (const route of ["/api/chats", "/api/settings", "/api/models", "/api/subscriptions"]) {
	const response = await request(route);
	assert.equal(response.status, 401, `Anonymous ${route} must require authentication.`);
}
console.log("[deploy-verify] pages and API require authentication");

const manifest = await request("/manifest.webmanifest");
assert.equal(manifest.status, 200);
const app = await manifest.json();
assert.equal(app.start_url, "/");
assert.equal(app.display, "standalone");
for (const [icon, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]]) {
	const response = await request(`/icons/${icon}`);
	assert.equal(response.status, 200, icon);
	assert.match(response.headers.get("content-type") ?? "", /^image\/png/);
	const bytes = Buffer.from(await response.arrayBuffer());
	assert.equal(bytes.subarray(1, 4).toString(), "PNG", icon);
	assert.equal(bytes.readUInt32BE(16), size, `${icon}: width`);
	assert.equal(bytes.readUInt32BE(20), size, `${icon}: height`);
}
const worker = await request("/learning-sw.js", {
	headers: { "service-worker": "script", "sec-fetch-dest": "serviceworker" },
});
assert.equal(worker.status, 200, "The exact trusted worker must be public.");
assert.match(worker.headers.get("content-type") ?? "", /^application\/javascript(?:\s*;|$)/i);
assert.equal(worker.headers.get("cache-control")?.trim().toLowerCase(), "no-cache", "The worker must be revalidated.");
assert.equal(worker.headers.get("service-worker-allowed"), "/");
const workerBytes = Buffer.from(await worker.arrayBuffer());
const expectedWorkerBytes = fs.readFileSync(path.join(root, "public", "learning-sw.js"));
assert.ok(workerBytes.equals(expectedWorkerBytes), "The public worker must match the approved source bytes.");
for (const route of ["/icons/not-an-installation-asset.png", "/not-an-installation-script.js", "/learning-sw.js?alias=1", "/learning-sw.js/extra"]) {
	assert.equal((await request(route)).status, 303, `Anonymous ${route} must remain protected.`);
}
console.log("[deploy-verify] exact public manifest/icons/worker available; worker bytes and cache verified; other asset paths protected");

session = await loginGateway(access);
assert.equal(session.accountId, "owner");
try {
for (const route of ["/", "/study", "/review", "/api/chats", "/api/settings", "/api/models", "/api/plugins"]) {
	const response = await request(route, { authenticated: true });
	assert.equal(response.status, 200, `Authenticated ${route}`);
}
console.log("[deploy-verify] authenticated application and data endpoints respond");

const controls = { "x-learnharness-subscriptions": "1" };
assert.equal((await request("/api/subscriptions", { authenticated: true, headers: controls })).status, 200);
const invalidCommand = JSON.stringify({ providerId: "unsupported", op: "status" });
const sameOrigin = await request("/api/subscriptions", {
	authenticated: true, method: "POST", body: invalidCommand,
	headers: { ...controls, origin: access.origin, "sec-fetch-site": "same-origin", "content-type": "application/json" },
});
assert.equal(sameOrigin.status, 400, "Same-origin HTTPS subscription controls must reach command validation.");
const crossOrigin = await request("/api/subscriptions", {
	authenticated: true, method: "POST", body: invalidCommand,
	headers: { ...controls, origin: "https://unrelated.invalid", "sec-fetch-site": "cross-site", "content-type": "application/json" },
});
assert.equal(crossOrigin.status, 403, "Cross-origin subscription controls must be refused.");
console.log("[deploy-verify] HTTPS origin preserved; subscription command and CSRF boundaries pass");

const central = await fetch("https://learning.mimtech.fr/api/chats", { headers: { cookie: session.cookie }, redirect: "manual", signal: AbortSignal.timeout(15000) });
assert.equal(central.status, 401, "The central origin must never serve a user's teaching API.");
const account = await (await request("/api/account", { authenticated: true })).json();
assert.equal(account.id, "owner");
console.log("[deploy-verify] session bound to owner origin; central origin has no teaching API");
} finally { await session.close(); }
