/** Browser-only capabilities are resolved lazily, never during SSR. Private
 * subscription endpoints and encryption keys live only in request memory. */
import type {
	StudyPushSubscription, StudyReminderDevice, StudyReminderPreferences,
	StudyReminderStatus, StudyReminderTestResult,
} from "@/src/core/study-reminders";
import { parseStudyReminderPreferences } from "@/src/core/study-reminders";
import { studyRequest } from "@/lib/study-client";

export const STUDY_WORKER_PATH = "/learning-sw.js";
export const STUDY_REVIEW_PATH = "/review";

export type StudyPushUnavailableReason = "unsupported" | "insecure" | "desktop" | "install_required";
export interface StudyPushSupport {
	supported: boolean;
	permission: NotificationPermission;
	reason?: StudyPushUnavailableReason;
}
export interface StudyBrowserSubscription {
	endpoint: string;
	options?: { applicationServerKey: ArrayBuffer | ArrayBufferView | null };
	toJSON(): PushSubscriptionJSON;
	unsubscribe(): Promise<boolean>;
}
export interface StudyBrowserRegistration {
	pushManager: {
		getSubscription(): Promise<StudyBrowserSubscription | null>;
		subscribe(options: PushSubscriptionOptionsInit): Promise<StudyBrowserSubscription>;
	};
}
export interface StudyPushRuntime {
	support(): StudyPushSupport;
	requestPermission(): Promise<NotificationPermission>;
	getRegistration(): Promise<StudyBrowserRegistration | null>;
	register(signal?: AbortSignal): Promise<StudyBrowserRegistration>;
	fingerprint(endpoint: string): Promise<string>;
	timeZone(): string | null;
}

export interface StudyPushApi {
	status(signal?: AbortSignal): Promise<StudyReminderStatus>;
	key(signal?: AbortSignal): Promise<{ publicKey: string }>;
	savePreferences(preferences: StudyReminderPreferences, expectedRevision: number, signal?: AbortSignal): Promise<StudyReminderStatus>;
	registerDevice(subscription: StudyPushSubscription, label: string, signal?: AbortSignal): Promise<StudyReminderDevice>;
	removeDevice(id: string, signal?: AbortSignal): Promise<{ ok: true }>;
	snooze(until: string | null, expectedRevision: number, signal?: AbortSignal): Promise<StudyReminderStatus>;
	testDevice(id: string, signal?: AbortSignal): Promise<StudyReminderTestResult>;
}
export const studyPushApi: StudyPushApi = {
	status: signal => studyRequest("reminders", { signal }),
	key: signal => studyRequest("reminders/key", { signal }),
	savePreferences: (preferences, expectedRevision, signal) => studyRequest("reminders/preferences", { method: "PUT", body: { preferences, expectedRevision }, signal }),
	registerDevice: (subscription, label, signal) => studyRequest("reminders/devices", { method: "POST", body: { subscription, label }, signal }),
	removeDevice: (id, signal) => studyRequest(`reminders/devices/${encodeURIComponent(id)}`, { method: "DELETE", signal }),
	snooze: (until, expectedRevision, signal) => studyRequest("reminders/snooze", { method: "POST", body: { until, expectedRevision }, signal }),
	testDevice: (id, signal) => studyRequest(`reminders/devices/${encodeURIComponent(id)}/test`, { method: "POST", body: {}, signal }),
};

export type StudyPushClientErrorCode = "permission_denied" | "permission_dismissed" | "unsupported" |
	"subscription_changed" | "subscription_invalid" | "browser_unsubscribe_failed" | "request_cancelled" | "request_timeout" | "browser_unavailable" | "invalid_response";
export class StudyPushClientError extends Error {
	constructor(public readonly code: StudyPushClientErrorCode) { super(code); this.name = "StudyPushClientError"; }
}

/** A successful HTTP response is still untrusted. Project only the public DTO
 * after validating every value used by the settings UI or mutation controls. */
export function parseStudyReminderStatus(value: unknown): StudyReminderStatus {
	const fail = (): never => { throw new StudyPushClientError("invalid_response"); };
	const record = (input: unknown): input is Record<string, unknown> => typeof input === "object" && input !== null && !Array.isArray(input);
	const date = (input: unknown): input is string => typeof input === "string" && Number.isFinite(Date.parse(input)) && new Date(input).toISOString() === input;
	const nullableDate = (input: unknown): input is string | null => input === null || date(input);
	const count = (input: unknown): input is number => typeof input === "number" && Number.isSafeInteger(input) && input >= 0;
	if (!record(value) || !count(value.preferencesRevision) || !count(value.pendingCount) || !nullableDate(value.lastAcceptedAt)
		|| !["available", "account_unavailable", "source_unavailable"].includes(value.availability as string)
		|| !Array.isArray(value.devices) || value.devices.length > 10) return fail();
	let preferences: StudyReminderPreferences;
	try { preferences = parseStudyReminderPreferences(value.preferences); }
	catch { return fail(); }
	const devices = value.devices.map((input): StudyReminderDevice => {
		if (!record(input) || typeof input.id !== "string" || !/^[a-f0-9]{64}$/.test(input.id)
			|| typeof input.label !== "string" || input.label.length > 80 || /[\u0000-\u001f\u007f]/.test(input.label)
			|| !date(input.createdAt) || !date(input.updatedAt) || !nullableDate(input.lastAttemptAt) || !nullableDate(input.lastAcceptedAt)
			|| input.lastResult !== null && !["accepted", "failed", "uncertain", "expired", "cancelled"].includes(input.lastResult as string)
			|| typeof input.needsRenewal !== "boolean") return fail();
		return { id: input.id, label: input.label, createdAt: input.createdAt, updatedAt: input.updatedAt,
			lastAttemptAt: input.lastAttemptAt, lastAcceptedAt: input.lastAcceptedAt,
			lastResult: input.lastResult as StudyReminderDevice["lastResult"], needsRenewal: input.needsRenewal };
	});
	if (new Set(devices.map(device => device.id)).size !== devices.length) return fail();
	return { preferences, preferencesRevision: value.preferencesRevision, devices, pendingCount: value.pendingCount,
		lastAcceptedAt: value.lastAcceptedAt, availability: value.availability as StudyReminderStatus["availability"] };
}

function throwIfAborted(signal?: AbortSignal) {
	if (signal?.aborted) throw new StudyPushClientError("request_cancelled");
}

/** A stopped component cannot enroll a device after a late browser response. */
export async function boundPushOperation<T>(operation: Promise<T>, signal?: AbortSignal, timeoutMs = 20_000): Promise<T> {
	throwIfAborted(signal);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let aborted: (() => void) | undefined;
	try {
		const bound = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new StudyPushClientError("request_timeout")), timeoutMs);
			aborted = () => reject(new StudyPushClientError("request_cancelled"));
			signal?.addEventListener("abort", aborted, { once: true });
		});
		const result = await Promise.race([operation, bound]);
		throwIfAborted(signal);
		return result;
	} finally {
		clearTimeout(timer);
		if (aborted) signal?.removeEventListener("abort", aborted);
	}
}

export function studyVapidKey(value: string): Uint8Array<ArrayBuffer> {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new StudyPushClientError("subscription_invalid");
	let decoded: string;
	try { decoded = atob(value.replaceAll("-", "+").replaceAll("_", "/")); }
	catch { throw new StudyPushClientError("subscription_invalid"); }
	if (decoded.length !== 65 || decoded.charCodeAt(0) !== 4) throw new StudyPushClientError("subscription_invalid");
	const bytes = new Uint8Array(new ArrayBuffer(decoded.length));
	for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
	return bytes;
}

function sameKey(existing: StudyBrowserSubscription, expected: Uint8Array<ArrayBuffer>): boolean {
	const key = existing.options?.applicationServerKey;
	// Older implementations may omit the option. Reusing is preferable to
	// silently removing an already-authorized subscription in that case.
	if (!key) return true;
	const bytes = ArrayBuffer.isView(key) ? new Uint8Array(key.buffer, key.byteOffset, key.byteLength) : new Uint8Array(key);
	return bytes.length === expected.length && bytes.every((byte, index) => byte === expected[index]);
}

function serializedSubscription(subscription: StudyBrowserSubscription): StudyPushSubscription {
	const value = subscription.toJSON();
	if (!value.endpoint || !value.keys?.p256dh || !value.keys?.auth) throw new StudyPushClientError("subscription_invalid");
	return { endpoint: value.endpoint, expirationTime: value.expirationTime ?? null, keys: { p256dh: value.keys.p256dh, auth: value.keys.auth } };
}

export function createBrowserStudyPushRuntime(): StudyPushRuntime {
	const support = (): StudyPushSupport => {
		if (typeof window === "undefined" || typeof navigator === "undefined") return { supported: false, permission: "default", reason: "unsupported" };
		const permission = typeof Notification === "undefined" ? "default" : Notification.permission;
		if (navigator.userAgent.includes("Electron")) return { supported: false, permission, reason: "desktop" };
		if (!window.isSecureContext) return { supported: false, permission, reason: "insecure" };
		const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
		const standalone = (navigator as Navigator & { standalone?: boolean }).standalone || typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
		if (ios && !standalone) return { supported: false, permission, reason: "install_required" };
		if (!("serviceWorker" in navigator) || typeof Notification === "undefined" || !("PushManager" in window) || !window.crypto?.subtle) return { supported: false, permission, reason: "unsupported" };
		return { supported: true, permission };
	};
	const trusted = (registration: ServiceWorkerRegistration | undefined): ServiceWorkerRegistration | null => {
		if (!registration) return null;
		const worker = registration.active ?? registration.waiting ?? registration.installing;
		return registration.scope === new URL("/", window.location.origin).href && worker?.scriptURL === new URL(STUDY_WORKER_PATH, window.location.origin).href ? registration : null;
	};
	return {
		support,
		requestPermission: () => Notification.requestPermission(),
		getRegistration: async () => trusted(await navigator.serviceWorker.getRegistration("/")),
		register: async signal => {
			const registration = await navigator.serviceWorker.register(STUDY_WORKER_PATH, { scope: "/", updateViaCache: "none" });
			throwIfAborted(signal);
			if (registration.active?.state === "activated") return registration;
			await new Promise<void>((resolve, reject) => {
				const observed = new Set<ServiceWorker>();
				let timer: ReturnType<typeof setTimeout>;
				const cleanup = () => {
					clearTimeout(timer);
					for (const worker of observed) worker.removeEventListener("statechange", update);
					registration.removeEventListener("updatefound", update);
					signal?.removeEventListener("abort", abort);
				};
				const finish = (error?: Error) => { cleanup(); if (error) reject(error); else resolve(); };
				const abort = () => finish(new StudyPushClientError("request_cancelled"));
				function update() {
					if (registration.active?.state === "activated") { finish(); return; }
					for (const worker of [registration.installing, registration.waiting, registration.active]) {
						if (worker && !observed.has(worker)) { observed.add(worker); worker.addEventListener("statechange", update); }
					}
				}
				timer = setTimeout(() => finish(new StudyPushClientError("request_timeout")), 20_000);
				registration.addEventListener("updatefound", update);
				signal?.addEventListener("abort", abort, { once: true });
				if (signal?.aborted) abort(); else update();
			});
			return registration;
		},
		fingerprint: async endpoint => {
			const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
			return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
		},
		timeZone: () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } },
	};
}

export interface StudyPushDeviceState {
	support: StudyPushSupport;
	deviceId: string | null;
	device: StudyReminderDevice | null;
	subscriptionPresent: boolean;
}

export async function inspectStudyPushDevice(runtime: StudyPushRuntime, devices: StudyReminderDevice[], signal?: AbortSignal): Promise<StudyPushDeviceState> {
	const support = runtime.support();
	if (!support.supported) return { support, deviceId: null, device: null, subscriptionPresent: false };
	const registration = await boundPushOperation(runtime.getRegistration(), signal);
	const subscription = registration ? await boundPushOperation(registration.pushManager.getSubscription(), signal) : null;
	if (!subscription) return { support, deviceId: null, device: null, subscriptionPresent: false };
	const deviceId = await boundPushOperation(runtime.fingerprint(subscription.endpoint), signal);
	return { support, deviceId, device: devices.find(device => device.id === deviceId) ?? null, subscriptionPresent: true };
}

/** Call directly from the click handler. requestPermission happens before the
 * first await, including before key loading and worker registration on Safari. */
export async function enableStudyPushDevice(runtime: StudyPushRuntime, api: StudyPushApi, label: string, signal?: AbortSignal): Promise<StudyReminderDevice> {
	throwIfAborted(signal);
	const support = runtime.support();
	if (!support.supported) throw new StudyPushClientError("unsupported");
	if (support.permission === "denied") throw new StudyPushClientError("permission_denied");
	const permissionPromise = support.permission === "granted" ? Promise.resolve("granted" as const) : runtime.requestPermission();
	const permission = await boundPushOperation(permissionPromise, signal, 90_000);
	if (permission !== "granted") throw new StudyPushClientError(permission === "denied" ? "permission_denied" : "permission_dismissed");
	const { publicKey } = await api.key(signal);
	throwIfAborted(signal);
	const key = studyVapidKey(publicKey);
	const registration = await boundPushOperation(runtime.register(signal), signal);
	let subscription = await boundPushOperation(registration.pushManager.getSubscription(), signal);
	if (subscription && !sameKey(subscription, key)) throw new StudyPushClientError("subscription_changed");
	if (!subscription) subscription = await boundPushOperation(registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }), signal);
	throwIfAborted(signal);
	return api.registerDevice(serializedSubscription(subscription), label.trim(), signal);
}

export interface StudyPushRemovalResult { serverRemoved: boolean; browserUnsubscribed: boolean }
/** Try both sides independently. A network failure must not prevent a browser
 * unsubscribe, and a partial outcome must never be presented as full success. */
export async function disableStudyPushDevice(runtime: StudyPushRuntime, api: StudyPushApi, deviceId: string, signal?: AbortSignal): Promise<StudyPushRemovalResult> {
	throwIfAborted(signal);
	const server = boundPushOperation(api.removeDevice(deviceId, signal), signal).then(() => true, failure => {
		const error = failure as { code?: unknown; status?: unknown } | null;
		return error?.code === "not_found" || error?.status === 404; // an absent enrollment is already removed
	});
	const browser = (async () => {
		try {
			const registration = await boundPushOperation(runtime.getRegistration(), signal);
			const subscription = registration ? await boundPushOperation(registration.pushManager.getSubscription(), signal) : null;
			if (!subscription) return true;
			const actualId = await boundPushOperation(runtime.fingerprint(subscription.endpoint), signal);
			if (actualId !== deviceId) return false; // never unsubscribe another local capability
			const removed = await boundPushOperation(subscription.unsubscribe(), signal);
			return removed || (await boundPushOperation(registration!.pushManager.getSubscription(), signal)) === null;
		} catch { return false; }
	})();
	const [serverRemoved, browserUnsubscribed] = await Promise.all([server, browser]);
	throwIfAborted(signal);
	return { serverRemoved, browserUnsubscribed };
}
