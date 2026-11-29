import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createECDH } from "node:crypto";
import { test } from "node:test";
import {
	DEFAULT_STUDY_REMINDER_PREFERENCES, allowedStudyPushEndpoint, parseStudyReminderPreferences,
	parseStudyPushSubscription, studyReminderLocalTime, StudyReminderError,
	type StudyReminderAuthority, type StudyReminderPreferences,
} from "../src/core/study-reminders.ts";
import { createStudyReminderService } from "../src/server/study-reminders/index.ts";
import { createStudyReminderStore } from "../src/server/study-reminders/store.ts";
import { createStudyReminderAuthorityReader } from "../src/server/study-reminders/authority.ts";
import type { StudyPushSendInput } from "../src/server/study-reminders/transport.ts";
import { isSensitivePath } from "../src/agent/tools/fs-shared.ts";

function fixture(at = "2026-11-29T18:00:00.000Z") {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-reminders-"));
	let current = Date.parse(at), version = "a".repeat(64), enabled = true, stale = false, due = 1, newAvailable = 0;
	let onReady: (() => Promise<void>) | undefined;
	let send: (input: StudyPushSendInput) => Promise<{ statusCode: number; retryAfterSeconds?: number }> = async () => ({ statusCode: 201 });
	const calls: StudyPushSendInput[] = [];
	const authority = (): StudyReminderAuthority | null => enabled ? { accountId: "owner", authorityHash: version, enabled: true,
		issuedAt: current - 1000, expiresAt: stale ? current - 1 : current + 29_000 } : null;
	const options = {
		directory, now: () => current, getAccountAuthority: authority,
		readiness: async () => { await onReady?.(); return { duePropositions: due, newAvailable, nextDue: null }; },
		send: async (input: StudyPushSendInput) => { calls.push(input); return send(input); },
	};
	const service = createStudyReminderService(options), store = createStudyReminderStore({ directory });
	const subscription = (name = "one") => {
		const curve = createECDH("prime256v1"); curve.generateKeys();
		return { endpoint: `https://fcm.googleapis.com/wp/${name}`, expirationTime: null,
			keys: { p256dh: curve.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 7).toString("base64url") } };
	};
	const preferences = (patch: Partial<StudyReminderPreferences> = {}) => ({ ...structuredClone(DEFAULT_STUDY_REMINDER_PREFERENCES), enabled: true, timeHHmm: "19:00", ...patch });
	return {
		service, store, options, directory, calls, subscription, preferences,
		enable: async (patch: Partial<StudyReminderPreferences> = {}) => service.updatePreferences(preferences(patch), (await service.getStatus()).preferencesRevision),
		register: async (name = "one") => service.registerDevice({ subscription: subscription(name), label: name }),
		time: (at: string | number) => { current = typeof at === "string" ? Date.parse(at) : at; },
		advance: (ms: number) => { current += ms; },
		rotate: () => { version = "b".repeat(64); },
		revoke: () => { enabled = false; },
		expire: () => { stale = true; },
		due: (value: number) => { due = value; },
		new: (value: number) => { newAvailable = value; },
		onReady: (callback?: () => Promise<void>) => { onReady = callback; },
		sender: (callback: typeof send) => { send = callback; },
		cleanup: () => { service.stop(); fs.rmSync(directory, { recursive: true, force: true }); },
	};
}
const hasCode = (code: string) => (error: unknown) => error instanceof StudyReminderError && error.code === code;

test("reminder preferences require a chosen slot and validate quiet hours, days and zone", () => {
	assert.equal(DEFAULT_STUDY_REMINDER_PREFERENCES.enabled, false);
	assert.equal(DEFAULT_STUDY_REMINDER_PREFERENCES.timeHHmm, null);
	assert.throws(() => parseStudyReminderPreferences({ ...DEFAULT_STUDY_REMINDER_PREFERENCES, enabled: true }), hasCode("invalid_preferences"));
	for (const patch of [{ timeZone: "Mars/Unknown" }, { timeHHmm: "24:00" }, { days: [1, 1] }, { days: [] }, { quietHours: { start: "18:00", end: "08:00" } }, { quietHours: { start: "22:00", end: "22:00" } }, { extra: true }]) {
		assert.throws(() => parseStudyReminderPreferences({ ...DEFAULT_STUDY_REMINDER_PREFERENCES, enabled: true, timeHHmm: "19:00", ...patch }), hasCode("invalid_preferences"));
	}
	assert.equal(parseStudyReminderPreferences({ ...DEFAULT_STUDY_REMINDER_PREFERENCES, enabled: true, timeHHmm: "19:00", quietHours: { start: "22:00", end: "08:00" } }).timeHHmm, "19:00");
});
test("push endpoints are restricted to exact public service authorities and opaque paths", () => {
	for (const endpoint of ["https://fcm.googleapis.com/wp/opaque", "https://updates.push.services.mozilla.com/wpush/v2/opaque", "https://web.push.apple.com/opaque", "https://wns2-by3p.notify.windows.com/w/?token=opaque"]) assert.equal(allowedStudyPushEndpoint(endpoint), true, endpoint);
	for (const endpoint of ["http://fcm.googleapis.com/wp/a", "https://fcm.googleapis.com:8443/wp/a", "https://name:secret@fcm.googleapis.com/a", "https://fcm.googleapis.com/a#x", "https://fcm.googleapis.com.evil.invalid/a", "https://notpush.apple.com/a", "https://evilpush.apple.com/a", "https://127.0.0.1/a", "https://[::1]/a", "https://private.invalid/a", "https://fcm.googleapis.com\\@127.0.0.1/a"]) assert.equal(allowedStudyPushEndpoint(endpoint), false, endpoint);
});
test("subscription validator bounds keys, expiration and unknown fields", () => {
	const f = fixture();
	try {
		const subscription = f.subscription(); assert.deepEqual(parseStudyPushSubscription(subscription), subscription);
		for (const patch of [{ keys: { ...subscription.keys, auth: "a" } }, { expirationTime: -1 }, { endpoint: "https://localhost/a" }, { accountId: "other" }]) assert.throws(() => parseStudyPushSubscription({ ...subscription, ...patch }), hasCode("invalid_subscription"));
	} finally { f.cleanup(); }
});
test("disabled profiles create no reminder files, keys, timers or network calls", async () => {
	const f = fixture();
	try {
		assert.equal((await f.service.getStatus()).preferences.enabled, false);
		await f.service.tick(); assert.deepEqual(fs.readdirSync(f.directory), []); assert.equal(f.calls.length, 0);
	} finally { f.cleanup(); }
});
test("private state and VAPID are mode600, hidden from file tools and never public DTOs", async () => {
	const f = fixture();
	try {
		const publicKey = await f.service.getPublicKey(); assert.equal(publicKey.length, 87);
		await f.register(); await f.enable();
		const serialized = JSON.stringify(await f.service.getStatus());
		for (const field of ["endpoint", "p256dh", "privateKey", "authorityHash", "https://fcm"]) assert.equal(serialized.includes(field), false, field);
		for (const file of [f.store.stateFile, f.store.keysFile]) { assert.equal(fs.statSync(file).mode & 0o777, 0o600); assert.equal(isSensitivePath(file), true); }
		assert.equal(await f.service.getPublicKey(), publicKey);
	} finally { f.cleanup(); }
});
test("one due reminder per device/local date persists across service restart", async () => {
	const f = fixture(); let restarted: ReturnType<typeof createStudyReminderService> | undefined;
	try {
		await f.register(); await f.enable(); await f.service.tick(); await f.service.tick();
		assert.equal(f.calls.length, 1); assert.deepEqual(f.calls[0]!.message, { kind: "study-reminder", locale: "fr" });
		assert.equal(JSON.stringify(f.calls[0]!.message).includes("owner"), false);
		f.service.stop(); restarted = createStudyReminderService(f.options); await restarted.tick();
		assert.equal(f.calls.length, 1); assert.equal((await restarted.getStatus()).devices[0]!.lastResult, "accepted");
		f.advance(86400_000); await restarted.tick(); assert.equal(f.calls.length, 2);
	} finally { restarted?.stop(); f.cleanup(); }
});
test("new cards alone never trigger a due reminder, and completed reviews cancel pending jobs", async () => {
	const f = fixture();
	try {
		await f.register(); await f.enable(); f.due(0); f.new(20); await f.service.tick(); assert.equal(f.calls.length, 0);
		f.due(1); let reads = 0;
		f.onReady(async () => { if (++reads === 2) f.due(0); });
		await f.service.tick(); assert.equal(f.calls.length, 0); assert.equal(f.store.read().jobs[0]!.state, "cancelled");
	} finally { f.cleanup(); }
});
test("preference CAS rejects a second device's stale save or snooze", async () => {
	const f = fixture();
	try {
		const first = await f.enable(); assert.equal(first.preferencesRevision, 1);
		await assert.rejects(f.service.updatePreferences(f.preferences({ timeHHmm: "20:00" }), 0), hasCode("revision_conflict"));
		await f.service.snooze("2026-11-30T18:00:00.000Z", 1);
		await assert.rejects(f.service.snooze(null, 1), hasCode("revision_conflict"));
		assert.equal((await f.service.getStatus()).preferences.timeHHmm, "19:00");
	} finally { f.cleanup(); }
});
test("a snooze delays sending without changing FSRS or sending after quiet hours", async () => {
	const f = fixture();
	try {
		await f.register(); await f.enable();
		await f.service.snooze("2026-11-29T18:30:00.000Z", 1); await f.service.tick(); assert.equal(f.calls.length, 0);
		f.advance(31 * 60_000); await f.service.tick(); assert.equal(f.calls.length, 1);
		assert.equal(f.calls[0]!.ttlSeconds <= 7200, true);
	} finally { f.cleanup(); }
});
test("DST missing and repeated local slots produce at most one daily reminder", async () => {
	for (const [before, after, repeated] of [
		["2026-03-29T00:59:00.000Z", "2026-03-29T01:00:00.000Z", "2026-03-29T01:30:00.000Z"],
		["2026-10-25T00:29:00.000Z", "2026-10-25T00:30:00.000Z", "2026-10-25T01:30:00.000Z"],
	] as const) {
		const f = fixture(before);
		try { await f.register(); await f.enable({ timeHHmm: "02:30" }); await f.service.tick(); assert.equal(f.calls.length, 0); f.time(after); await f.service.tick(); f.time(repeated); await f.service.tick(); assert.equal(f.calls.length, 1); }
		finally { f.cleanup(); }
	}
	assert.equal(studyReminderLocalTime(Date.parse("2026-10-25T01:30:00Z"), "Europe/Paris").minute, 150);
});
test("missing/expired authority fails closed and authority rotation requires device renewal", async () => {
	const f = fixture();
	try {
		const input = { subscription: f.subscription(), label: "phone" };
		const device = await f.service.registerDevice(input); await f.enable(); f.rotate();
		await f.service.tick(); assert.equal(f.calls.length, 0); assert.equal((await f.service.getStatus()).devices[0]!.needsRenewal, true);
		await assert.rejects(f.service.testDevice(device.id), hasCode("authority_unavailable"));
		await f.service.registerDevice(input); await f.service.tick(); assert.equal(f.calls.length, 1);
		f.expire(); await assert.rejects(f.service.getPublicKey(), hasCode("authority_unavailable"));
		assert.equal((await f.service.getStatus()).availability, "account_unavailable");
		f.revoke(); await f.service.tick(); assert.equal(f.calls.length, 1);
	} finally { f.cleanup(); }
});
test("an unavailable FSRS source never means zero due or unregisters a device", async () => {
	const f = fixture();
	try {
		await f.register(); await f.enable(); f.onReady(async () => { throw new Error("disabled plugin"); });
		await f.service.tick(); assert.equal(f.calls.length, 0);
		const status = await f.service.getStatus(); assert.equal(status.availability, "source_unavailable"); assert.equal(status.devices.length, 1);
	} finally { f.cleanup(); }
});
test("an explicit transport test can retry independently of a disabled FSRS source", async () => {
	const f = fixture();
	try {
		const device = await f.register(); f.sender(async () => ({ statusCode: 503 }));
		assert.equal((await f.service.testDevice(device.id)).status, "pending");
		f.onReady(async () => { throw new Error("disabled plugin"); }); f.sender(async () => ({ statusCode: 201 })); f.advance(61_000);
		await f.service.tick(); assert.equal(f.calls.length, 2); assert.equal((await f.service.getStatus()).devices[0]!.lastResult, "accepted");
	} finally { f.cleanup(); }
});
test("transient HTTP responses retry within bounds; expired subscriptions are removed", async () => {
	const f = fixture();
	try {
		await f.register(); await f.enable(); f.sender(async () => ({ statusCode: 503 }));
		await f.service.tick(); assert.equal(f.calls.length, 1);
		await f.service.tick(); assert.equal(f.calls.length, 1);
		f.advance(61_000); await f.service.tick(); assert.equal(f.calls.length, 2);
		f.advance(301_000); f.sender(async () => ({ statusCode: 410 })); await f.service.tick();
		assert.equal(f.calls.length, 3); assert.equal((await f.service.getStatus()).devices.length, 0);
	} finally { f.cleanup(); }
});
test("quiet hours block an otherwise retryable queued reminder", async () => {
	const f = fixture();
	try {
		await f.register(); await f.enable({ quietHours: { start: "20:00", end: "08:00" } }); f.sender(async () => ({ statusCode: 429, retryAfterSeconds: 3600 }));
		await f.service.tick(); f.advance(3601_000); await f.service.tick(); assert.equal(f.calls.length, 1);
		f.advance(3601_000); await f.service.tick(); assert.equal(f.calls.length, 1); assert.equal(f.store.read().jobs[0]!.state, "expired");
	} finally { f.cleanup(); }
});
test("a network timeout is uncertain and is not automatically dispatched again", async () => {
	const f = fixture();
	try {
		await f.register(); await f.enable(); f.sender(async () => { throw new Error("network, may already be accepted"); });
		await f.service.tick(); f.advance(300_000); await f.service.tick();
		assert.equal(f.calls.length, 1); assert.equal((await f.service.getStatus()).devices[0]!.lastResult, "uncertain");
	} finally { f.cleanup(); }
});
test("withdrawn preferences during asynchronous readiness prevent dispatch", async () => {
	const f = fixture();
	try {
		await f.register(); const enabled = await f.enable(); let first = true;
		f.onReady(async () => {
			if (!first) return; first = false;
			await f.service.updatePreferences(f.preferences({ enabled: false }), enabled.preferencesRevision);
		});
		await f.service.tick(); assert.equal(f.calls.length, 0); assert.equal((await f.service.getStatus()).preferences.enabled, false);
	} finally { f.cleanup(); }
});
test("every retry rereads account authority and max attempts remains bounded", async () => {
	const f = fixture();
	try {
		await f.register(); await f.enable(); f.sender(async () => ({ statusCode: 503 }));
		await f.service.tick(); f.advance(61_000); f.rotate(); await f.service.tick();
		assert.equal(f.calls.length, 1); assert.equal((await f.service.getStatus()).devices[0]!.needsRenewal, true);
	} finally { f.cleanup(); }
	const other = fixture();
	try {
		await other.register(); await other.enable(); other.sender(async () => ({ statusCode: 503 }));
		await other.service.tick(); other.advance(61_000); await other.service.tick(); other.advance(301_000); await other.service.tick();
		other.advance(3600_000); await other.service.tick(); assert.equal(other.calls.length, 3); assert.equal((await other.service.getStatus()).devices[0]!.lastResult, "failed");
	} finally { other.cleanup(); }
});
test("old operational receipts are pruned while device acceptance and subscriptions survive", async () => {
	const f = fixture();
	try {
		const device = await f.register(); await f.service.testDevice(device.id);
		const acceptedAt = (await f.service.getStatus()).devices[0]!.lastAcceptedAt;
		f.advance(33 * 86400_000); await f.service.tick();
		assert.equal(f.store.read().jobs.length, 0); const status = await f.service.getStatus();
		assert.equal(status.devices.length, 1); assert.equal(status.devices[0]!.lastAcceptedAt, acceptedAt); assert.equal(f.calls.length, 1);
	} finally { f.cleanup(); }
});
test("crash recovery never re-sends a persisted in-flight job", async () => {
	const f = fixture();
	try {
		const device = await f.register(); await f.service.testDevice(device.id);
		f.store.mutate(state => { state.jobs[0]!.state = "sending"; state.devices[0]!.lastResult = null; });
		await f.service.tick(); assert.equal(f.calls.length, 1); assert.equal(f.store.read().jobs[0]!.state, "uncertain");
	} finally { f.cleanup(); }
});
test("directory fsync failure while reserving a send prevents HTTP, including recovery of the old pending snapshot", async () => {
	const f = fixture(); let restarted: ReturnType<typeof createStudyReminderService> | undefined;
	const originalFsync = fs.fsyncSync;
	let pendingSnapshot = "", directoryFd: number | undefined;
	try {
		await f.register(); await f.enable();
		fs.fsyncSync = fd => {
			if (fs.fstatSync(fd).isDirectory()) {
				const text = fs.readFileSync(f.store.stateFile, "utf8");
				const state = JSON.parse(text) as { jobs: { state: string }[] };
				if (state.jobs.some(job => job.state === "pending")) pendingSnapshot = text;
				if (state.jobs.some(job => job.state === "sending")) {
					directoryFd = fd;
					throw Object.assign(new Error("synthetic directory sync failure"), { code: "EIO" });
				}
			}
			originalFsync(fd);
		};
		await assert.rejects(f.service.tick(), hasCode("storage_unavailable"));
		fs.fsyncSync = originalFsync;
		assert.equal(f.calls.length, 0); assert.ok(pendingSnapshot); assert.notEqual(directoryFd, undefined);
		assert.throws(() => fs.fstatSync(directoryFd!), { code: "EBADF" });
		// Model an OS crash losing the failed rename: the last durable state
		// remains pending, but no external attempt ever started.
		f.service.stop(); fs.writeFileSync(f.store.stateFile, pendingSnapshot);
		restarted = createStudyReminderService(f.options); await restarted.tick(); await restarted.tick();
		assert.equal(f.calls.length, 1); assert.equal(f.store.read().jobs[0]!.state, "accepted");
	} finally { fs.fsyncSync = originalFsync; restarted?.stop(); f.cleanup(); }
});
test("a durable sending reservation survives failure to persist acceptance and recovers as uncertain", async () => {
	const f = fixture(); let restarted: ReturnType<typeof createStudyReminderService> | undefined;
	const originalFsync = fs.fsyncSync;
	let durableSending = "";
	try {
		await f.register(); await f.enable();
		fs.fsyncSync = fd => {
			if (fs.fstatSync(fd).isDirectory()) {
				const text = fs.readFileSync(f.store.stateFile, "utf8");
				const state = JSON.parse(text) as { jobs: { state: string }[] };
				if (state.jobs.some(job => job.state === "accepted")) throw Object.assign(new Error("synthetic acceptance sync failure"), { code: "EIO" });
				originalFsync(fd);
				if (state.jobs.some(job => job.state === "sending")) durableSending = text;
				return;
			}
			originalFsync(fd);
		};
		f.sender(async () => { assert.ok(durableSending, "directory sync must complete before sending"); return { statusCode: 201 }; });
		await assert.rejects(f.service.tick(), hasCode("storage_unavailable"));
		fs.fsyncSync = originalFsync; assert.equal(f.calls.length, 1); assert.ok(durableSending);
		// The acceptance rename can be lost after power failure, but its
		// previously synced reservation cannot become an unattempted pending job.
		f.service.stop(); fs.writeFileSync(f.store.stateFile, durableSending);
		restarted = createStudyReminderService(f.options); await restarted.tick(); await restarted.tick();
		assert.equal(f.calls.length, 1); assert.equal(f.store.read().jobs[0]!.state, "uncertain");
		assert.equal((await restarted.getStatus()).devices[0]!.lastResult, "uncertain");
	} finally { fs.fsyncSync = originalFsync; restarted?.stop(); f.cleanup(); }
});
test("test notifications are coalesced per device/minute and removal aborts an in-flight test", async () => {
	const f = fixture();
	try {
		const device = await f.register();
		await f.service.testDevice(device.id); await f.service.testDevice(device.id); assert.equal(f.calls.length, 1);
		f.advance(60_000); let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
		f.sender(input => new Promise((_resolve, reject) => { input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }); entered(); }));
		const pending = f.service.testDevice(device.id); await started; await f.service.removeDevice(device.id); await pending;
		assert.equal((await f.service.getStatus()).devices.length, 0); assert.equal(f.calls.length, 2);
	} finally { f.cleanup(); }
});
test("device enrollment is bounded and deduplicated without exposing endpoints", async () => {
	const f = fixture();
	try {
		const subscription = f.subscription(); const a = await f.service.registerDevice({ subscription, label: "A" });
		const b = await f.service.registerDevice({ subscription, label: "B" }); assert.equal(a.id, b.id);
		for (let i = 1; i < 10; i++) await f.register(`phone-${i}`);
		await assert.rejects(f.register("phone-11"), hasCode("device_limit"));
		assert.equal((await f.service.getStatus()).devices.length, 10);
	} finally { f.cleanup(); }
});
test("corrupt, world-readable or symlinked private files fail closed without overwrite", async () => {
	const f = fixture();
	try {
		await f.register(); const original = fs.readFileSync(f.store.stateFile, "utf8");
		fs.writeFileSync(f.store.stateFile, "{bad"); await assert.rejects(f.service.getStatus(), hasCode("storage_unavailable"));
		assert.equal(fs.readFileSync(f.store.stateFile, "utf8"), "{bad"); fs.writeFileSync(f.store.stateFile, original); fs.chmodSync(f.store.stateFile, 0o644);
		await assert.rejects(f.service.getStatus(), hasCode("storage_unavailable")); fs.chmodSync(f.store.stateFile, 0o600);
		fs.unlinkSync(f.store.stateFile); fs.symlinkSync(f.store.keysFile, f.store.stateFile);
		await assert.rejects(f.service.getStatus(), hasCode("storage_unavailable"));
	} finally { f.cleanup(); }
});
test("gateway leases have exact schema, fixed identity, expiry/TTL and safe private file semantics", () => {
	const f = fixture();
	try {
		const file = path.join(f.directory, ".env.authority.json"), now = Date.parse("2026-11-29T18:00:00Z");
		const valid = { schemaVersion: 1, id: "owner", authorityHash: "a".repeat(64), enabled: true, issuedAt: now - 1000, expiresAt: now + 29000 };
		const read = createStudyReminderAuthorityReader({ accountId: "owner", file, now: () => now });
		assert.equal(read(), null);
		for (const patch of [{}, { id: "other" }, { issuedAt: now + 1 }, { expiresAt: now }, { expiresAt: now + 30_001 }, { enabled: false }, { extra: true }]) {
			fs.writeFileSync(file, JSON.stringify({ ...valid, ...patch }), { mode: 0o600 });
			assert.equal(read()?.accountId ?? null, Object.keys(patch).length ? null : "owner");
		}
		fs.chmodSync(file, 0o644); assert.equal(read(), null);
	} finally { f.cleanup(); }
});
