import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { it } from "node:test";

const source = fs.readFileSync(new URL("../public/learning-sw.js", import.meta.url), "utf8");
function worker(windows: Array<{ url: string; focus?: () => Promise<unknown> }> = []) {
	const handlers = new Map<string, (event: Record<string, unknown>) => void>();
	const notifications: Array<{ title: string; options: Record<string, unknown> }> = [];
	const opened: string[] = [];
	let claimed = 0, skipped = 0;
	const self = {
		location: { origin: "https://alice.learning.example" },
		addEventListener(type: string, listener: (event: Record<string, unknown>) => void) { handlers.set(type, listener); },
		skipWaiting: async () => { skipped++; },
		registration: { showNotification: async (title: string, options: Record<string, unknown>) => { notifications.push({ title, options }); } },
		clients: {
			claim: async () => { claimed++; },
			matchAll: async () => windows,
			openWindow: async (url: string) => { opened.push(url); },
		},
	};
	const forbid = () => { throw new Error("The reminder worker must never cache or fetch private data"); };
	vm.runInNewContext(source, { self, URL, fetch: forbid, importScripts: forbid, caches: new Proxy({}, { get: forbid }) });
	return {
		handlers, notifications, opened,
		clients: self.clients,
		claimed: () => claimed, skipped: () => skipped,
		async dispatch(type: string, event: Record<string, unknown> = {}) {
			const pending: Promise<unknown>[] = [];
			handlers.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => pending.push(promise) });
			await Promise.all(pending);
		},
	};
}

it("always displays a visible generic push, including empty and malformed payloads", async () => {
	const w = worker();
	await w.dispatch("push");
	await w.dispatch("push", { data: { json: () => { throw Error("malformed"); } } });
	assert.equal(w.notifications.length, 2);
	for (const { title, options } of w.notifications) {
		assert.equal(title, "LearnHarness");
		assert.match(String(options.body), /Votre séance de révision est prête/);
		assert.equal(options.tag, "learnharness-review");
		assert.equal(options.renotify, false);
	}
});

it("only locale and known kind affect generic copy; all supplied content and URLs are ignored", async () => {
	const w = worker();
	await w.dispatch("push", { data: { json: () => ({ locale: "en", kind: "study-reminder-test", title: "PRIVATE TITLE", body: "PRIVATE LESSON", href: "https://attacker.invalid/token", tag: "PRIVATE IDENTIFIER", icon: "https://attacker.invalid/pixel" }) } });
	const notification = w.notifications[0]!;
	assert.equal(notification.title, "LearnHarness");
	assert.equal(notification.options.body, "Review reminders are ready on this device.");
	assert.equal(notification.options.tag, "learnharness-review-test");
	assert.equal(notification.options.icon, "/icons/icon-192.png");
	assert.doesNotMatch(JSON.stringify(notification), /PRIVATE|attacker|token/);
});

it("clicks open only the fixed same-origin review page and preserve an open lesson", async () => {
	let focused = false, closed = false;
	const w = worker([{ url: "https://alice.learning.example/chat/private-draft", focus: async () => { focused = true; } }]);
	await w.dispatch("notificationclick", { notification: { close: () => { closed = true; }, data: { href: "https://attacker.invalid" } } });
	assert.equal(closed, true);
	assert.equal(focused, false);
	assert.deepEqual(w.opened, ["https://alice.learning.example/review"]);
});

it("reuses only an exact global review page, never another account or a scoped review", async () => {
	let focused = 0;
	const w = worker([
		{ url: "https://bob.learning.example/review", focus: async () => { throw Error("foreign account"); } },
		{ url: "https://alice.learning.example/review?sheetId=old", focus: async () => { throw Error("scoped review"); } },
		{ url: "https://alice.learning.example/review", focus: async () => { focused++; } },
	]);
	await w.dispatch("notificationclick", { notification: { close() {} } });
	assert.equal(focused, 1);
	assert.deepEqual(w.opened, []);
});

it("a client enumeration failure still opens the fixed same-origin review destination", async () => {
	const w = worker();
	w.clients.matchAll = async () => { throw Error("clients unavailable"); };
	await w.dispatch("notificationclick", { notification: { close() {} } });
	assert.deepEqual(w.opened, ["https://alice.learning.example/review"]);
});

it("has no fetch/cache/background-sync handlers and activates only the trusted static code", async () => {
	const w = worker();
	assert.deepEqual([...w.handlers.keys()].sort(), ["activate", "install", "notificationclick", "push"]);
	await w.dispatch("install");
	await w.dispatch("activate");
	assert.equal(w.claimed(), 1);
	assert.equal(w.skipped(), 1);
});
