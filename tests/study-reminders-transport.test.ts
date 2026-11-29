import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import { createECDH } from "node:crypto";
import type { lookup as dnsLookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { createStudyPushLookup, createStudyPushSender, isPublicStudyPushAddress, type StudyPushSendInput } from "../src/server/study-reminders/transport.ts";
import { StudyReminderError } from "../src/core/study-reminders.ts";

function input(): StudyPushSendInput {
	const browser = createECDH("prime256v1"), server = createECDH("prime256v1"); browser.generateKeys(); server.generateKeys();
	const scalar = server.getPrivateKey();
	return {
		subscription: { endpoint: "https://fcm.googleapis.com/wp/opaque", expirationTime: null,
			keys: { p256dh: browser.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 2).toString("base64url") } },
		keys: { subject: "https://learning.mimtech.fr", publicKey: server.getPublicKey().toString("base64url"), privateKey: Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]).toString("base64url") },
		message: { kind: "study-reminder", locale: "fr" }, topic: "a".repeat(32), ttlSeconds: 7200, signal: new AbortController().signal,
	};
}
function fakeRequest(handler: (options: https.RequestOptions, response: (response: IncomingMessage) => void, request: EventEmitter, body: unknown) => void): typeof https.request {
	return ((options: https.RequestOptions, callback: (response: IncomingMessage) => void) => {
		const request = new EventEmitter() as EventEmitter & { end: (body?: unknown) => void };
		request.end = body => { queueMicrotask(() => handler(options, callback, request, body)); };
		return request;
	}) as unknown as typeof https.request;
}
function respond(callback: (response: IncomingMessage) => void, statusCode: number, chunks: Buffer[] = [], headers: Record<string, string> = {}) {
	const response = Object.assign(new EventEmitter(), { statusCode, headers });
	callback(response as unknown as IncomingMessage);
	for (const chunk of chunks) response.emit("data", chunk);
	response.emit("end");
}
const unavailable = (error: unknown) => error instanceof StudyReminderError && error.code === "transport_unavailable";
const resolver = (addresses: { address: string; family: number }[]) => (async () => addresses) as unknown as typeof dnsLookup;
function resolve(lookup: ReturnType<typeof createStudyPushLookup>, all = false): Promise<{ address: unknown; family: number | undefined }> {
	return new Promise((resolve, reject) => lookup("fcm.googleapis.com", { all }, (error, address, family) => error ? reject(error) : resolve({ address, family })));
}

test("public IP validation denies local, metadata, multicast, mapped, special and documentation ranges", () => {
	for (const address of ["8.8.8.8", "1.1.1.1", "142.250.74.234", "2606:4700:4700::1111"]) assert.equal(isPublicStudyPushAddress(address), true, address);
	for (const address of ["127.0.0.1", "0.0.0.0", "10.0.1.2", "100.100.100.200", "172.30.240.2", "192.168.1.1", "169.254.169.254", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "255.255.255.255", "::1", "::", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "fe80::1", "fc00::1", "ff02::1", "2001:db8::1", "2002:7f00:1::", "64:ff9b::7f00:1", "2606:4700:4700::1111%lo0"]) assert.equal(isPublicStudyPushAddress(address), false, address);
});
test("lookup pins only public answers and rejects mixed/private/rebinding DNS results", async () => {
	assert.deepEqual(await resolve(createStudyPushLookup(resolver([{ address: "2606:4700:4700::1111", family: 6 }, { address: "8.8.8.8", family: 4 }]))), { address: "8.8.8.8", family: 4 });
	const all = await resolve(createStudyPushLookup(resolver([{ address: "8.8.8.8", family: 4 }])), true); assert.deepEqual(all.address, [{ address: "8.8.8.8", family: 4 }]);
	for (const addresses of [[], [{ address: "127.0.0.1", family: 4 }], [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }]]) await assert.rejects(resolve(createStudyPushLookup(resolver(addresses))), { code: "EACCES" });
});
test("unknown service hosts never reach DNS", async () => {
	let calls = 0; const lookup = createStudyPushLookup((async () => { calls++; return [{ address: "8.8.8.8", family: 4 }]; }) as unknown as typeof dnsLookup);
	await assert.rejects(new Promise((resolve, reject) => lookup("endpoint-secret.attacker.invalid", {}, (error, address) => error ? reject(error) : resolve(address))), error => (error as NodeJS.ErrnoException).code === "EACCES" && !(error as Error).message.includes("secret"));
	assert.equal(calls, 0);
});
test("the official Web Push SDK encrypts the minimal payload locally; HTTPS options disable proxy/redirect behavior", async () => {
	const value = input(); let calls = 0;
	const sender = createStudyPushSender({ request: fakeRequest((options, callback, _request, body) => {
		calls++;
		assert.equal(options.hostname, "fcm.googleapis.com"); assert.equal(options.port, 443); assert.equal(options.path, "/wp/opaque");
		assert.equal(options.servername, "fcm.googleapis.com"); assert.equal(options.rejectUnauthorized, true); assert.equal(options.method, "POST");
		assert.equal((options.agent as https.Agent).options.proxyEnv?.HTTPS_PROXY, undefined);
		assert.equal(typeof options.lookup, "function");
		assert.ok(Buffer.isBuffer(body)); assert.equal(body.includes(Buffer.from("study-reminder")), false);
		respond(callback, 201);
	}) });
	assert.deepEqual(await sender(value), { statusCode: 201 }); assert.equal(calls, 1);
});
test("redirects are returned once and never followed; Retry-After is bounded without exposing a body", async () => {
	let calls = 0;
	const sender = createStudyPushSender({ request: fakeRequest((_options, callback) => { calls++; respond(callback, 302, [Buffer.from("private operator body")], { location: "https://127.0.0.1/secret", "retry-after": "60000" }); }) });
	assert.deepEqual(await sender(input()), { statusCode: 302, retryAfterSeconds: 7200 }); assert.equal(calls, 1);
});
test("HTTP-date Retry-After is honored as well as integer delays", async () => {
	const nextHour = new Date(Date.now() + 3600_000).toUTCString();
	const sender = createStudyPushSender({ request: fakeRequest((_options, callback) => respond(callback, 429, [], { "retry-after": nextHour })) });
	const result = await sender(input());
	assert.equal(result.statusCode, 429); assert.ok(result.retryAfterSeconds! >= 3599 && result.retryAfterSeconds! <= 3600);
});
test("oversized provider responses abort without acceptance or endpoint details", async () => {
	const sender = createStudyPushSender({ request: fakeRequest((_options, callback) => respond(callback, 201, [Buffer.alloc(4097)])) });
	await assert.rejects(sender(input()), unavailable);
});
test("absolute deadline settles even if a request never responds or acknowledges abort", async () => {
	const sender = createStudyPushSender({ deadlineMs: 5, request: fakeRequest(() => {}) });
	await assert.rejects(sender(input()), unavailable);
});
test("caller cancellation aborts an in-flight HTTPS exchange", async () => {
	let started!: () => void; const entered = new Promise<void>(resolve => { started = resolve; }); const controller = new AbortController();
	const value = input(); value.signal = controller.signal;
	const sender = createStudyPushSender({ request: fakeRequest(() => started()) });
	const pending = sender(value); await entered; controller.abort(); await assert.rejects(pending, unavailable);
});
test("the connected socket is rechecked and cannot switch to a private address", async () => {
	const sender = createStudyPushSender({ request: fakeRequest((_options, callback, request) => {
		const socket = Object.assign(new EventEmitter(), { remoteAddress: "127.0.0.1" });
		request.emit("socket", socket); socket.emit("secureConnect"); respond(callback, 201);
	}) });
	await assert.rejects(sender(input()), unavailable);
});
test("invalid endpoints are rejected before any SDK encryption or network request", async () => {
	let calls = 0;
	const sender = createStudyPushSender({ request: fakeRequest(() => { calls++; }) });
	const value = input(); value.subscription.endpoint = "https://169.254.169.254/latest/meta-data";
	await assert.rejects(sender(value), unavailable); assert.equal(calls, 0);
});
