import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import {
	boundPushOperation, createBrowserStudyPushRuntime, disableStudyPushDevice, enableStudyPushDevice, inspectStudyPushDevice, parseStudyReminderStatus, studyPushApi, studyVapidKey,
	type StudyBrowserSubscription, type StudyPushApi, type StudyPushRuntime,
} from "../lib/study-push-client.ts";
import { RemindersSection, reminderDate, reminderDraftPreferences } from "../components/settings/reminders-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { LocaleProvider, useLocale } from "../components/i18n.tsx";
import { DEFAULT_STUDY_REMINDER_PREFERENCES, type StudyReminderStatus, type StudyReminderDevice } from "../src/core/study-reminders.ts";

const publicKey = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url");
const device: StudyReminderDevice = { id: "a".repeat(64), label: "My fixture phone", createdAt: "2026-11-29T00:00:00.000Z", updatedAt: "2026-11-29T00:00:00.000Z", lastAcceptedAt: null, lastAttemptAt: null, lastResult: null, needsRenewal: false };
const status = (): StudyReminderStatus => ({ preferences: { ...DEFAULT_STUDY_REMINDER_PREFERENCES, days: [...DEFAULT_STUDY_REMINDER_PREFERENCES.days] }, preferencesRevision: 0, devices: [], pendingCount: 0, lastAcceptedAt: null, availability: "available" });

function setup(options: { permission?: NotificationPermission; existing?: boolean; key?: Uint8Array<ArrayBuffer>; supported?: boolean } = {}) {
	const calls: string[] = [];
	let permission: NotificationPermission = options.permission ?? "default";
	let existing = options.existing ?? false;
	let serverState = status();
	const subscription: StudyBrowserSubscription = {
		endpoint: "https://fcm.googleapis.com/fixture-endpoint",
		options: { applicationServerKey: options.key?.buffer ?? studyVapidKey(publicKey).buffer },
		toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fixture-endpoint", expirationTime: null, keys: { p256dh: publicKey, auth: Buffer.alloc(16, 1).toString("base64url") } }),
		unsubscribe: async () => { calls.push("unsubscribe"); existing = false; return true; },
	};
	const registration = { pushManager: {
		getSubscription: async () => { calls.push("get-subscription"); return existing ? subscription : null; },
		subscribe: async (settings: PushSubscriptionOptionsInit) => { calls.push("subscribe"); assert.equal(settings.userVisibleOnly, true); assert.ok(settings.applicationServerKey); existing = true; return subscription; },
	} };
	const browser: StudyPushRuntime = {
		support: () => ({ supported: options.supported ?? true, permission, ...(!options.supported && options.supported !== undefined ? { reason: "unsupported" as const } : {}) }),
		requestPermission: () => { calls.push("permission"); permission = "granted"; return Promise.resolve(permission); },
		getRegistration: async () => { calls.push("get-registration"); return registration; },
		register: async () => { calls.push("register-worker"); return registration; },
		fingerprint: async () => { calls.push("fingerprint"); return device.id; },
		timeZone: () => "Europe/Paris",
	};
	const api: StudyPushApi = {
		status: async () => { calls.push("status"); return structuredClone(serverState); },
		key: async () => { calls.push("key"); return { publicKey }; },
		savePreferences: async (preferences, expectedRevision) => { calls.push("save"); serverState = { ...serverState, preferences, preferencesRevision: expectedRevision + 1 }; return structuredClone(serverState); },
		registerDevice: async (serialized, label) => { calls.push("register-device"); assert.equal(serialized.endpoint, subscription.endpoint); const saved = { ...device, label }; serverState.devices = [saved]; return saved; },
		removeDevice: async id => { calls.push("remove-device"); serverState.devices = serverState.devices.filter(record => record.id !== id); return { ok: true }; },
		snooze: async (until, expectedRevision) => { serverState = { ...serverState, preferences: { ...serverState.preferences, snoozedUntil: until }, preferencesRevision: expectedRevision + 1 }; return structuredClone(serverState); },
		testDevice: async () => ({ status: "accepted", acceptedAt: "2026-11-29T00:00:00.000Z" }),
	};
	return { calls, browser, api, subscription };
}

it("permission is requested synchronously in the gesture, before any key or network operation", async () => {
	const f = setup();
	const pending = enableStudyPushDevice(f.browser, f.api, "My phone");
	assert.deepEqual(f.calls, ["permission"]);
	const result = await pending;
	assert.equal(result.id, device.id);
	assert.deepEqual(f.calls, ["permission", "key", "register-worker", "get-subscription", "subscribe", "register-device"]);
});

it("a refused permission is never requested again and never registers a worker or subscription", async () => {
	const f = setup({ permission: "denied" });
	await assert.rejects(enableStudyPushDevice(f.browser, f.api, "My phone"), (error: { code?: string }) => error.code === "permission_denied");
	assert.deepEqual(f.calls, []);
});

it("read-only inspection identifies an existing device without prompting, registering or persisting anything", async () => {
	const f = setup({ existing: true, permission: "granted" });
	const result = await inspectStudyPushDevice(f.browser, [device]);
	assert.equal(result.device?.id, device.id);
	assert.equal(result.subscriptionPresent, true);
	assert.deepEqual(f.calls, ["get-registration", "get-subscription", "fingerprint"]);
	assert.doesNotMatch(JSON.stringify(result), /fixture-endpoint|p256dh|auth/);
});

it("uses an existing subscription after an explicit gesture instead of duplicating it", async () => {
	const f = setup({ existing: true, permission: "granted" });
	await enableStudyPushDevice(f.browser, f.api, "My phone");
	assert.equal(f.calls.filter(call => call === "subscribe").length, 0);
	assert.equal(f.calls.filter(call => call === "register-device").length, 1);
});

it("an aborted permission request cannot enroll after its late answer", async () => {
	const f = setup();
	let resolve!: (permission: NotificationPermission) => void;
	f.browser.requestPermission = () => new Promise<NotificationPermission>(done => { resolve = done; });
	const controller = new AbortController();
	const pending = enableStudyPushDevice(f.browser, f.api, "My phone", controller.signal);
	controller.abort();
	await assert.rejects(pending, (error: { code?: string }) => error.code === "request_cancelled");
	resolve("granted");
	await Promise.resolve();
	assert.deepEqual(f.calls, []);
});

it("reports a dismissed permission and an unsupported browser without enrolling anything", async () => {
	const f = setup();
	f.browser.requestPermission = async () => "default";
	await assert.rejects(enableStudyPushDevice(f.browser, f.api, "My phone"), (error: { code?: string }) => error.code === "permission_dismissed");
	assert.deepEqual(f.calls, []);
	const unsupported = setup({ supported: false });
	await assert.rejects(enableStudyPushDevice(unsupported.browser, unsupported.api, "Phone"), (error: { code?: string }) => error.code === "unsupported");
	assert.deepEqual(unsupported.calls, []);
});

it("a changed VAPID key never silently replaces an existing browser subscription", async () => {
	const f = setup({ existing: true, permission: "granted", key: new Uint8Array(new ArrayBuffer(65)) });
	await assert.rejects(enableStudyPushDevice(f.browser, f.api, "My phone"), (error: { code?: string }) => error.code === "subscription_changed");
	assert.equal(f.calls.includes("unsubscribe"), false);
	assert.equal(f.calls.includes("register-device"), false);
});

it("disabling still unsubscribes the browser when server removal fails, with an honest partial result", async () => {
	const f = setup({ existing: true, permission: "granted" });
	f.api.removeDevice = async () => { throw Error("network"); };
	assert.deepEqual(await disableStudyPushDevice(f.browser, f.api, device.id), { serverRemoved: false, browserUnsubscribed: true });
	assert.ok(f.calls.includes("unsubscribe"));
});

it("disabling reports browser failure independently and never unsubscribes a different local capability", async () => {
	const f = setup({ existing: true, permission: "granted" });
	assert.deepEqual(await disableStudyPushDevice(f.browser, f.api, "b".repeat(64)), { serverRemoved: true, browserUnsubscribed: false });
	assert.equal(f.calls.includes("unsubscribe"), false);
	f.subscription.unsubscribe = async () => { throw Error("browser unavailable"); };
	assert.deepEqual(await disableStudyPushDevice(f.browser, f.api, device.id), { serverRemoved: true, browserUnsubscribed: false });
});

it("already absent enrollments are safe to reconcile after an uncertain DELETE", async () => {
	const f = setup({ existing: false, permission: "granted" });
	f.api.removeDevice = async () => { throw { code: "not_found", status: 404 }; };
	assert.deepEqual(await disableStudyPushDevice(f.browser, f.api, device.id), { serverRemoved: true, browserUnsubscribed: true });
});

it("browser operations have bounded deadlines and VAPID input is validated without leaking its value", async () => {
	await assert.rejects(boundPushOperation(new Promise(() => {}), undefined, 5), (error: { code?: string }) => error.code === "request_timeout");
	assert.throws(() => studyVapidKey("not a key"), (error: { message?: string }) => error.message === "subscription_invalid");
	assert.equal(studyVapidKey(publicKey).byteLength, 65);
});

it("the actual capability detector explains iOS installation, Electron and insecure contexts without requesting permission", () => {
	const keys = ["window", "navigator", "Notification"] as const;
	const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	let asked = 0;
	const windowValue = { isSecureContext: true, PushManager: {}, crypto: { subtle: {} }, matchMedia: () => ({ matches: false }) };
	const navigatorValue = { userAgent: "Safari iPhone", platform: "iPhone", maxTouchPoints: 1, serviceWorker: {}, standalone: false };
	try {
		Object.defineProperty(globalThis, "window", { configurable: true, value: windowValue });
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: navigatorValue });
		Object.defineProperty(globalThis, "Notification", { configurable: true, value: { permission: "default", requestPermission: () => { asked++; } } });
		const runtime = createBrowserStudyPushRuntime();
		assert.equal(runtime.support().reason, "install_required");
		navigatorValue.standalone = true;
		assert.equal(runtime.support().supported, true);
		navigatorValue.userAgent = "LearnHarness Electron/44";
		assert.equal(runtime.support().reason, "desktop");
		navigatorValue.userAgent = "Safari";
		windowValue.isSecureContext = false;
		assert.equal(runtime.support().reason, "insecure");
		windowValue.isSecureContext = true;
		navigatorValue.standalone = false;
		navigatorValue.platform = "MacIntel";
		navigatorValue.maxTouchPoints = 5;
		assert.equal(runtime.support().reason, "install_required");
		assert.equal(asked, 0);
	} finally {
		for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
});

it("reminder schedules require a chosen enabled time, days and a slot outside quiet hours", () => {
	const draft = { enabled: true, timeZone: "Europe/Paris", timeHHmm: "", days: [1], quiet: false, quietStart: "", quietEnd: "", locale: "fr" as const, snoozedUntil: null };
	assert.throws(() => reminderDraftPreferences(draft), (error: { field?: string }) => error.field === "timeHHmm");
	assert.throws(() => reminderDraftPreferences({ ...draft, timeHHmm: "19:00", quiet: true, quietStart: "18:00", quietEnd: "07:00" }), (error: { field?: string }) => error.field === "timeHHmm");
	assert.equal(reminderDraftPreferences({ ...draft, timeHHmm: "17:00", quiet: true, quietStart: "18:00", quietEnd: "07:00" }).timeHHmm, "17:00");
	assert.throws(() => reminderDraftPreferences({ ...draft, timeHHmm: "17:00", days: [] }), (error: { field?: string }) => error.field === "days");
	assert.match(reminderDate("2026-11-29T15:00:00.000Z", "fr", "Europe/Paris")!, /16:00/);
});

it("status responses validate nested public values and retain no unexpected transport fields", () => {
	const valid = { ...status(), devices: [device] };
	assert.deepEqual(parseStudyReminderStatus({ ...valid, authorityHash: "not-public", devices: [{ ...device, endpoint: "not-public", keys: {} }] }), valid);
	for (const invalid of [
		null, [], { settings: { version: 1 } }, { ...valid, preferences: undefined },
		{ ...valid, preferences: { ...valid.preferences, days: null } },
		{ ...valid, preferencesRevision: -1 }, { ...valid, pendingCount: "0" },
		{ ...valid, availability: "unknown" }, { ...valid, lastAcceptedAt: "yesterday" },
		{ ...valid, devices: {} }, { ...valid, devices: [device, device] },
		{ ...valid, devices: [{ ...device, label: {} }] }, { ...valid, devices: [{ ...device, lastResult: "delivered" }] },
	]) assert.throws(() => parseStudyReminderStatus(invalid), (error: { code?: string }) => error.code === "invalid_response");
});

async function settingsFixture(run: (f: { calls: string[]; api: StudyPushApi; browser: StudyPushRuntime; subscription: StudyBrowserSubscription; click: (text: string) => Promise<void>; input: (name: string, value: string) => Promise<void>; submit: () => Promise<void>; language: (value: "fr" | "en") => Promise<void> }) => Promise<void>, options?: Parameters<typeof setup>[0], beforeRender?: (fixture: ReturnType<typeof setup>) => void) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	let active: Element = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const prototype = dom.window.HTMLElement.prototype;
	const originalFocus = prototype.focus;
	const originalSet = prototype.setAttribute;
	const oldAttach = Object.getOwnPropertyDescriptor(prototype, "attachEvent"), oldDetach = Object.getOwnPropertyDescriptor(prototype, "detachEvent");
	Object.assign(prototype, { attachEvent() {}, detachEvent() {} });
	prototype.setAttribute = function (name: string, value: string) { originalSet.call(this, name.toLowerCase(), value); };
	prototype.focus = function () { if (this.closest("[inert]") || this.hasAttribute("disabled")) return; active = this; this.dispatchEvent(new dom.window.Event("focusin", { bubbles: true })); };
	const style = (element: HTMLElement) => ({ display: element.style.display || "block", visibility: element.style.visibility || "visible", position: element.style.position || "static", overflow: element.style.overflow || "visible", paddingLeft: "0px", paddingRight: "0px", marginLeft: "0px", marginRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px" });
	const globals = { React, window: dom.window, document: dom.document, location: { protocol: "http:" }, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, HTMLInputElement: dom.window.HTMLInputElement, MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent, NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 }, getComputedStyle: style, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	Object.assign(dom.window, { getComputedStyle: style, innerWidth: 1200 });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("#root")!);
	const f = setup(options);
	beforeRender?.(f);
	let setLanguage!: (value: "fr" | "en") => void;
	function LanguageProbe() { setLanguage = useLocale().setLocale; return null; }
	try {
		await act(async () => root.render(<LocaleProvider initialLocale="en"><LanguageProbe /><InteractionLayersProvider><RemindersSection runtime={{ api: f.api, browser: f.browser }} /></InteractionLayersProvider></LocaleProvider>));
		await run({ ...f,
			click: async text => { const target = [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === text); assert.ok(target, text); await act(async () => target.click()); },
			input: async (name, value) => { const target = document.querySelector<HTMLInputElement>(`input[name='${name}']`)!; assert.ok(target); await act(async () => { const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set; if (setter) setter.call(target, value); else target.value = value; target.dispatchEvent(new dom.window.Event("input", { bubbles: true })); target.dispatchEvent(new dom.window.Event("change", { bubbles: true })); }); },
			submit: async () => { await act(async () => document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))); },
			language: async value => { await act(async () => setLanguage(value)); },
		});
	} finally {
		await act(async () => root.unmount());
		await new Promise(resolve => setTimeout(resolve, 5));
		prototype.focus = originalFocus; prototype.setAttribute = originalSet;
		for (const [key, descriptor] of [["attachEvent", oldAttach], ["detachEvent", oldDetach]] as const) { if (descriptor) Object.defineProperty(prototype, key, descriptor); else Reflect.deleteProperty(prototype, key); }
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
}

it("opening reminders settings is read-only and never asks for notification permission", async () => settingsFixture(async f => {
	assert.equal(f.calls.includes("permission"), false);
	await f.click("Configure reminders");
	assert.ok(document.querySelector("[data-testid='reminder-dialog']"));
	assert.equal(document.querySelector<HTMLInputElement>("input[name='timeHHmm']")!.value, "");
	assert.equal(document.querySelector("form")!.hasAttribute("novalidate"), true);
	assert.equal(f.calls.includes("permission"), false);
	assert.equal(f.calls.includes("subscribe"), false);
	assert.equal(f.calls.includes("register-worker"), false);
	assert.match(document.body.textContent!, /Signing out does not unsubscribe/);
}));

it("an unrelated JSON 200 response leaves settings open with a retryable error and no mutations", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () => Response.json({ settings: { version: 1 } });
	try {
		await settingsFixture(async f => {
			assert.match(document.querySelector("[role='alert']")!.textContent!, /invalid response/);
			await f.click("Configure reminders");
			assert.ok(document.querySelector("[data-testid='reminder-dialog']"));
			assert.match(document.querySelector("[role='alert']")!.textContent!, /invalid response/);
			assert.equal(document.querySelector("form > fieldset")!.hasAttribute("disabled"), true);
			await f.submit();
			assert.equal(f.calls.includes("save"), false);
			assert.equal(f.calls.includes("permission"), false);
			f.api.status = async () => status();
			await f.click("Check saved state");
			assert.equal(document.querySelector("[role='alert']"), null);
			assert.equal(document.querySelector("form > fieldset")!.hasAttribute("disabled"), false);
		}, undefined, f => { f.api.status = studyPushApi.status; });
	} finally { globalThis.fetch = originalFetch; }
});

it("a malformed refresh preserves the draft and blocks cached-device actions until a valid read", async () => settingsFixture(async f => {
	await f.click("Configure reminders");
	await act(async () => document.querySelector<HTMLButtonElement>("[role='switch']")!.click());
	await f.input("timeHHmm", "19:05");
	f.api.status = async () => ({ ...status(), devices: [{ ...device, label: null }] } as unknown as StudyReminderStatus);
	await act(async () => window.dispatchEvent(new window.Event("focus")));
	assert.match(document.querySelector("[role='alert']")!.textContent!, /invalid response/);
	assert.equal(document.querySelector<HTMLInputElement>("input[name='timeHHmm']")!.value, "19:05");
	assert.equal(document.querySelector("form > fieldset")!.hasAttribute("disabled"), true);
	const disable = [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Disable on this device")!;
	assert.equal(disable.disabled, true);
	await f.submit();
	assert.equal(f.calls.includes("save"), false);
	assert.equal(f.calls.includes("remove-device"), false);
	assert.equal(f.calls.includes("permission"), false);
	f.api.status = async () => status();
	await f.click("Check saved state");
	assert.equal(document.querySelector<HTMLInputElement>("input[name='timeHHmm']")!.value, "19:05");
	assert.equal(document.querySelector("form > fieldset")!.hasAttribute("disabled"), false);
	await f.submit();
	assert.equal(f.calls.filter(call => call === "save").length, 1);
}, { existing: true, permission: "granted" }));

it("an invalid enabled schedule keeps the dialog and input intact instead of saving or asking permission", async () => settingsFixture(async f => {
	await f.click("Configure reminders");
	await act(async () => document.querySelector<HTMLButtonElement>("[role='switch']")!.click());
	await f.submit();
	assert.equal(f.calls.includes("save"), false);
	assert.equal(f.calls.includes("permission"), false);
	assert.equal(document.querySelector<HTMLInputElement>("input[name='timeHHmm']")!.getAttribute("aria-invalid"), "true");
	assert.equal(document.querySelector<HTMLInputElement>("input[name='timeHHmm']")!.value, "");
	assert.match(document.querySelector("[role='alert']")!.textContent!, /Check the reminder time/);
}));

it("lock-screen previews are a separate profile opt-in and do not enroll this device or enable the schedule", async () => settingsFixture(async f => {
	await f.click("Configure reminders");
	const preview = document.querySelector<HTMLButtonElement>("[aria-label='Show the concept on the lock screen']")!;
	assert.equal(preview.getAttribute("aria-checked"), "false");
	await act(async () => preview.click());
	assert.equal((await f.api.status()).preferences.showConcept, undefined);
	await f.submit();
	const saved = (await f.api.status()).preferences;
	assert.equal(saved.showConcept, true);
	assert.equal(saved.enabled, false);
	assert.equal(saved.timeHHmm, null);
	assert.equal(f.calls.includes("permission"), false);
	assert.equal(f.calls.includes("register-device"), false);
}));

it("saving a valid schedule uses its revision and only a separate explicit device action asks permission", async () => settingsFixture(async f => {
	await f.click("Configure reminders");
	await act(async () => document.querySelector<HTMLButtonElement>("[role='switch']")!.click());
	await f.input("timeHHmm", "19:05");
	await f.submit();
	assert.equal(f.calls.filter(call => call === "save").length, 1);
	assert.equal(f.calls.includes("permission"), false);
	assert.match(document.body.textContent!, /Reminder schedule saved/);
	await f.click("Enable on this device");
	assert.equal(f.calls.filter(call => call === "permission").length, 1);
	assert.equal(f.calls.filter(call => call === "register-device").length, 1);
}));

it("a concurrent schedule conflict preserves the draft through locale changes and close recovery", async () => settingsFixture(async f => {
	await f.click("Configure reminders");
	await act(async () => document.querySelector<HTMLButtonElement>("[role='switch']")!.click());
	await f.input("timeHHmm", "19:05");
	f.api.savePreferences = async (preferences, revision) => {
		assert.equal(preferences.timeHHmm, "19:05"); assert.equal(revision, 0);
		throw { code: "revision_conflict", status: 409 };
	};
	await f.submit();
	assert.match(document.querySelector("[role='alert']")!.textContent!, /another device/);
	assert.equal(document.querySelector<HTMLInputElement>("input[name='timeHHmm']")!.value, "19:05");
	await f.click("Close");
	assert.match(document.body.textContent!, /Discard unsaved reminder changes/);
	await f.click("Keep editing");
	await f.language("fr");
	assert.equal(document.querySelector<HTMLInputElement>("input[name='timeHHmm']")!.value, "19:05");
	assert.equal(document.querySelector<HTMLInputElement>("input[name='timeZone']")!.value, "Europe/Paris");
	assert.equal(f.calls.includes("permission"), false);
}));

it("a double removal failure never claims that either browser or server reminders are off", async () => settingsFixture(async f => {
	f.api.removeDevice = async () => { throw Error("server unavailable"); };
	f.subscription.unsubscribe = async () => { throw Error("browser unavailable"); };
	await f.click("Configure reminders");
	await f.click("Disable on this device");
	await f.click("Disable reminders");
	const alerts = [...document.querySelectorAll("[role='alert']")].map(element => element.textContent).join("\n");
	assert.match(alerts, /Removal could not be confirmed on both/);
	assert.doesNotMatch(alerts, /Server reminders are off|browser is unsubscribed|Reminders disabled/);
	assert.ok([...document.querySelectorAll("button")].some(button => button.textContent === "Retry disabling"));
}, { existing: true, permission: "granted" }));
