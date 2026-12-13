import { createHash, ECDH } from "node:crypto";
import {
	parseStudyReminderPreferences, parseStudyPushSubscription, reminderMinute,
	isReminderQuietMinute, studyReminderLocalTime, StudyReminderError,
	type StudyReminderAuthority, type StudyReminderDevice, type StudyReminderPreferences,
	type StudyReminderReadiness, type StudyReminderStatus, type StudyReminderTestResult,
} from "../../core/study-reminders.ts";
import { createStudyReminderStore, type ReminderJob, type ReminderState, type StoredReminderDevice } from "./store.ts";
import { createStudyPushSender, reminderConcept, type StudyPushSender } from "./transport.ts";
import { requireStudyReminderAuthority, validStudyReminderAuthority } from "./authority.ts";

export { createStudyReminderAuthorityReader } from "./authority.ts";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const iso = (value: number) => new Date(value).toISOString();
const RETENTION_MS = 32 * 24 * 60 * 60 * 1000;
const WINDOW_MINUTES = 120;
const MAX_ATTEMPTS = 3;
const ACTIVE = new Set(["pending", "sending"]);

function publicDevice(device: StoredReminderDevice, authority: StudyReminderAuthority | null): StudyReminderDevice {
	const { id, label, createdAt, updatedAt, lastAttemptAt, lastAcceptedAt, lastResult } = device;
	return { id, label, createdAt, updatedAt, lastAttemptAt, lastAcceptedAt, lastResult,
		needsRenewal: device.needsRenewal || authority !== null && (authority.accountId !== device.accountId || authority.authorityHash !== device.authorityHash) };
}
function matchingAuthority(device: { accountId: string; authorityHash: string }, authority: StudyReminderAuthority): boolean {
	return device.accountId === authority.accountId && device.authorityHash === authority.authorityHash;
}
function validReadiness(value: StudyReminderReadiness): boolean {
	return Number.isSafeInteger(value?.duePropositions) && value.duePropositions >= 0 &&
		Number.isSafeInteger(value.newAvailable) && value.newAvailable >= 0 &&
		(value.nextDue === null || typeof value.nextDue === "string" && Number.isFinite(Date.parse(value.nextDue)));
}
function hasReviewCards(ready: StudyReminderReadiness): boolean {
	// Flashcards already applies the daily new-card allowance in newAvailable.
	return ready.duePropositions > 0 || ready.newAvailable > 0;
}
function prune(state: ReminderState, now: number) {
	// Operational receipts only. lastAcceptedDate survives pruning, and no
	// course, review grade, FSRS interval or subscription is aged out here.
	state.jobs = state.jobs.filter(job => ACTIVE.has(job.state) || Date.parse(job.createdAt) >= now - RETENTION_MS);
	for (const job of state.jobs) if (job.state === "pending" && Date.parse(job.expiresAt) <= now) job.state = "expired";
}
function scheduledWindow(preferences: StudyReminderPreferences, now: number) {
	const local = studyReminderLocalTime(now, preferences.timeZone);
	const target = preferences.timeHHmm === null ? null : reminderMinute(preferences.timeHHmm);
	const allowed = preferences.enabled && target !== null && preferences.days.includes(local.weekday);
	return { ...local, target, allowed,
		ready: allowed && local.minute >= target! && local.minute - target! < WINDOW_MINUTES &&
			!isReminderQuietMinute(local.minute, preferences.quietHours) &&
			(preferences.snoozedUntil === null || Date.parse(preferences.snoozedUntil) <= now),
		remaining: target === null ? 0 : Math.max(0, WINDOW_MINUTES - (local.minute - target)) * 60_000,
	};
}

export function createStudyReminderService(options: {
	directory: string;
	getAccountAuthority: () => StudyReminderAuthority | null | Promise<StudyReminderAuthority | null>;
	readiness: (includeConcept?: boolean) => Promise<StudyReminderReadiness>;
	/** Read-only projection of already prepared tasks. Never generate on a push tick. */
	coachReminder?: () => Promise<{ notion: string } | null>;
	send?: StudyPushSender;
	now?: () => number;
	vapidSubject?: string;
	intervalMs?: number;
}) {
	const store = createStudyReminderStore({ directory: options.directory });
	const now = options.now ?? Date.now;
	const sender = options.send ?? createStudyPushSender();
	const subject = options.vapidSubject ?? "https://learning.mimtech.fr";
	if (!/^https:\/\//.test(subject) || new URL(subject).username || new URL(subject).password) throw new StudyReminderError("storage_unavailable");
	const active = new Map<string, AbortController>();
	let interval: ReturnType<typeof setInterval> | undefined;
	let tickPromise: Promise<void> | undefined;
	let stopped = false;
	const authority = async () => {
		try {
			const value = await options.getAccountAuthority();
			return validStudyReminderAuthority(value, now()) ? value : null;
		} catch { return null; }
	};
	const readiness = async (includeConcept = false) => {
		try {
			const value = await options.readiness(includeConcept);
			if (!validReadiness(value)) throw new Error("Invalid readiness");
			return value;
		} catch { throw new StudyReminderError("source_unavailable"); }
	};
	const coachReminder = async () => {
		try { return await options.coachReminder?.() ?? null; }
		catch { return null; } // Prepared exercises are optional; preserve ordinary review reminders.
	};
	const getStatus = async (): Promise<StudyReminderStatus> => {
		const account = await authority();
		let availability: StudyReminderStatus["availability"] = account ? "available" : "account_unavailable";
		if (account) try { await readiness(); } catch { availability = "source_unavailable"; }
		const state = store.read();
		const accepted = state.devices.flatMap(device => device.lastAcceptedAt ? [device.lastAcceptedAt] : []).sort();
		return { preferences: state.preferences, preferencesRevision: state.preferencesRevision, devices: state.devices.map(device => publicDevice(device, account)),
			pendingCount: state.jobs.filter(job => ACTIVE.has(job.state)).length,
			lastAcceptedAt: accepted.at(-1) ?? null, availability };
	};
	const abortActive = (deviceId?: string) => {
		const jobs = store.read().jobs;
		for (const [id, controller] of active) {
			const job = jobs.find(item => item.id === id);
			if (!deviceId || job?.deviceId === deviceId) controller.abort();
		}
	};
	const receipt = (id: string): StudyReminderTestResult => {
		const state = store.read(), job = state.jobs.find(item => item.id === id);
		const device = job && state.devices.find(item => item.id === job.deviceId);
		return { status: job?.state ?? "cancelled", acceptedAt: job?.state === "accepted" ? device?.lastAcceptedAt ?? null : null };
	};
	const sendJob = async (id: string): Promise<void> => {
		let state = store.read();
		let job = state.jobs.find(item => item.id === id), device = job && state.devices.find(item => item.id === job?.deviceId);
		if (!job || job.state !== "pending" || !device || stopped || Date.parse(job.nextAttemptAt) > now()) return;
		if (Date.parse(job.expiresAt) <= now()) { store.mutate(data => { const item = data.jobs.find(item => item.id === id); if (item?.state === "pending") item.state = "expired"; }); return; }
		const account = await authority();
		if (!account || stopped) return; // lease refresh can recover while the job is valid
		if (!matchingAuthority(job, account) || !matchingAuthority(device, account) || device.needsRenewal) {
			store.mutate(data => {
				const item = data.jobs.find(item => item.id === id), target = data.devices.find(item => item.id === job!.deviceId);
				if (item?.state === "pending") item.state = "cancelled";
				if (target) target.needsRenewal = true;
			}); return;
		}
		let coach: { notion: string } | null = null;
		let concept: string | undefined;
		if (job.kind === "scheduled") {
			if (!scheduledWindow(state.preferences, now()).ready) return;
			let ready: StudyReminderReadiness;
			try { ready = await readiness(state.preferences.showConcept === true); } catch { return; }
			coach = await coachReminder();
			if (state.preferences.showConcept) concept = reminderConcept(coach ? coach.notion : ready.concept);
			// Reload after asynchronous readiness: preference/device revocation
			// during that call must take effect before reserving the send.
			state = store.read(); job = state.jobs.find(item => item.id === id); device = job && state.devices.find(item => item.id === job?.deviceId);
			if (!job || job.state !== "pending" || !device) return;
			const window = scheduledWindow(state.preferences, now());
			if ((!coach && !hasReviewCards(ready)) || !window.allowed) { store.mutate(data => { const item = data.jobs.find(item => item.id === id); if (item?.state === "pending") item.state = "cancelled"; }); return; }
			if (window.date !== job.localDate) { store.mutate(data => { const item = data.jobs.find(item => item.id === id); if (item?.state === "pending") item.state = "expired"; }); return; }
			if (!window.ready) return;
		}
		// A fresh lease is required immediately before every network attempt,
		// including explicit tests and retries. No client authority is accepted.
		const finalAuthority = await authority();
		if (!finalAuthority || stopped || !matchingAuthority(job, finalAuthority)) return;
		state = store.read(); job = state.jobs.find(item => item.id === id); device = job && state.devices.find(item => item.id === job?.deviceId);
		if (!job || job.state !== "pending" || !device || device.needsRenewal || !matchingAuthority(device, finalAuthority)) return;
		if (Date.parse(job.nextAttemptAt) > now() || Date.parse(job.expiresAt) <= now()) return;
		if (job.kind === "scheduled") {
			const window = scheduledWindow(state.preferences, now());
			if (!window.ready || window.date !== job.localDate) return;
		}
		if (device.subscription.expirationTime !== null && device.subscription.expirationTime <= now()) {
			store.mutate(data => { data.devices = data.devices.filter(item => item.id !== device!.id); for (const item of data.jobs) if (item.deviceId === device!.id && item.state === "pending") item.state = "expired"; }); return;
		}
		const keys = store.vapid(subject, state.devices.length === 0);
		const controller = new AbortController(); active.set(id, controller);
		try {
			const reserved = store.mutate(data => {
				const item = data.jobs.find(entry => entry.id === id), target = data.devices.find(entry => entry.id === device!.id);
				if (!item || item.state !== "pending" || !target || Date.parse(item.nextAttemptAt) > now() || Date.parse(item.expiresAt) <= now()) return false;
				if (item.attempts >= MAX_ATTEMPTS) { item.state = "failed"; target.lastResult = "failed"; return false; }
				item.state = "sending"; item.attempts++;
				target.lastAttemptAt = iso(now()); target.lastResult = null;
				return true;
			});
			if (!reserved) return;
			let result: Awaited<ReturnType<StudyPushSender>> | null = null;
			try {
				result = await sender({ subscription: device.subscription, keys,
					message: { kind: job.kind === "test" ? "study-reminder-test" : coach ? "coach-reminder" : "study-reminder", locale: state.preferences.locale,
						...(state.preferences.showConcept && concept ? { concept } : {}) },
					ttlSeconds: Math.max(0, Math.floor((Date.parse(job.expiresAt) - now()) / 1000)), topic: sha(job.id).slice(0, 32), signal: controller.signal });
			} catch { /* Ambiguous acceptance: no automatic resend after a network failure. */ }
			store.mutate(data => {
				const item = data.jobs.find(entry => entry.id === id), target = data.devices.find(entry => entry.id === device!.id);
				if (!item || item.state !== "sending") return;
				if (!result) item.state = "uncertain";
				else if (result.statusCode >= 200 && result.statusCode < 300) {
					item.state = "accepted";
					if (target) { target.lastAcceptedAt = iso(now()); if (item.kind === "scheduled") target.lastAcceptedDate = item.localDate; }
				} else if (result.statusCode === 404 || result.statusCode === 410) {
					item.state = "expired";
					data.devices = data.devices.filter(entry => entry.id !== item.deviceId);
					for (const pending of data.jobs) if (pending.deviceId === item.deviceId && pending.state === "pending") pending.state = "cancelled";
				} else if ((result.statusCode === 429 || result.statusCode >= 500) && item.attempts < MAX_ATTEMPTS && !controller.signal.aborted) {
					const delay = Math.max(60, result.retryAfterSeconds ?? (item.attempts === 1 ? 60 : 300));
					const next = now() + Math.min(7200, delay) * 1000;
					item.state = next < Date.parse(item.expiresAt) ? "pending" : "failed";
					item.nextAttemptAt = iso(next);
				} else item.state = "failed";
				if (target && !ACTIVE.has(item.state)) target.lastResult = item.state as StoredReminderDevice["lastResult"];
			});
		} finally { active.delete(id); }
	};
	const runTick = async () => {
		if (stopped) return;
		const initial = store.read();
		if (!initial.devices.length && !initial.jobs.length) return;
		store.mutate(state => {
			prune(state, now());
			for (const job of state.jobs) if (job.state === "sending" && !active.has(job.id)) {
				job.state = "uncertain";
				const device = state.devices.find(item => item.id === job.deviceId); if (device) device.lastResult = "uncertain";
			}
		});
		const account = await authority();
		if (!account || stopped) return;
		let ready: StudyReminderReadiness | null = null;
		try { ready = await readiness(); } catch { /* Explicit transport tests do not depend on Flashcards. */ }
		// Avoid reading any course sources outside a chosen slot, after all
		// devices have received today's reminder, or when cards already qualify.
		const windowAtRead = scheduledWindow(initial.preferences, now());
		const checkCoach = ready && !hasReviewCards(ready) && windowAtRead.ready &&
			initial.devices.some(device => matchingAuthority(device, account) && !device.needsRenewal && device.lastAcceptedDate !== windowAtRead.date);
		const coach = checkCoach && await coachReminder();
		if (stopped) return;
		if (ready) store.mutate(state => {
			const window = scheduledWindow(state.preferences, now());
			for (const device of state.devices) if (!matchingAuthority(device, account)) device.needsRenewal = true;
			if ((!coach && !hasReviewCards(ready) && window.ready) || !state.preferences.enabled) {
				for (const job of state.jobs) if (job.kind === "scheduled" && job.state === "pending") job.state = "cancelled";
				return;
			}
			if (!window.ready) return;
			for (const device of state.devices) {
				if (device.needsRenewal || !matchingAuthority(device, account) || device.lastAcceptedDate === window.date) continue;
				const id = sha(`scheduled:${device.id}:${window.date}`), existing = state.jobs.find(job => job.id === id);
				if (existing && !(existing.state === "cancelled" && existing.attempts === 0)) continue;
				const expiresAt = iso(now() + Math.min(7200_000, window.remaining));
				if (existing) { existing.state = "pending"; existing.expiresAt = expiresAt; existing.nextAttemptAt = iso(now()); existing.accountId = account.accountId; existing.authorityHash = account.authorityHash; }
				else if (state.jobs.length < 4096) state.jobs.push({ id, deviceId: device.id, accountId: account.accountId, authorityHash: account.authorityHash,
					kind: "scheduled", localDate: window.date, state: "pending", createdAt: iso(now()), expiresAt, nextAttemptAt: iso(now()), attempts: 0 });
			}
		});
		for (const job of store.read().jobs) if (job.state === "pending" && (ready || job.kind === "test")) await sendJob(job.id);
	};
	return {
		getStatus,
		async getPublicKey(): Promise<string> {
			requireStudyReminderAuthority(await authority(), now());
			const state = store.read(); return store.vapid(subject, state.devices.length === 0).publicKey;
		},
		async updatePreferences(input: unknown, expectedRevision: number): Promise<StudyReminderStatus> {
			const preferences = parseStudyReminderPreferences(input);
			if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new StudyReminderError("invalid_preferences", "expectedRevision");
			if (preferences.enabled) requireStudyReminderAuthority(await authority(), now());
			const hidePreviews = store.mutate(state => {
				if (state.preferencesRevision !== expectedRevision) throw new StudyReminderError("revision_conflict");
				const wasShowing = state.preferences.showConcept;
				state.preferences = preferences;
				state.preferencesRevision++;
				for (const job of state.jobs) if (job.state === "pending" && (job.kind === "scheduled" || !preferences.enabled)) job.state = "cancelled";
				return wasShowing && !preferences.showConcept;
			});
			if (!preferences.enabled || hidePreviews) {
				for (const controller of active.values()) controller.abort();
			}
			return getStatus();
		},
		async registerDevice(input: { subscription: unknown; label?: string }): Promise<StudyReminderDevice> {
			const account = requireStudyReminderAuthority(await authority(), now());
			const subscription = parseStudyPushSubscription(input.subscription);
			if (subscription.expirationTime !== null && subscription.expirationTime <= now()) throw new StudyReminderError("invalid_subscription");
			const label = input.label ?? "";
			if (typeof label !== "string" || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) throw new StudyReminderError("invalid_subscription", "label");
			try { ECDH.convertKey(Buffer.from(subscription.keys.p256dh, "base64url"), "prime256v1"); }
			catch { throw new StudyReminderError("invalid_subscription"); }
			const id = sha(subscription.endpoint), snapshot = store.read();
			store.vapid(subject, snapshot.devices.length === 0);
			const device = store.mutate(state => {
				const current = state.devices.find(item => item.id === id);
				if (!current && state.devices.length >= 10) throw new StudyReminderError("device_limit");
				if (current) {
					Object.assign(current, { label: label.trim(), accountId: account.accountId, authorityHash: account.authorityHash, subscription, needsRenewal: false, updatedAt: iso(now()) });
					return current;
				}
				const created: StoredReminderDevice = { id, label: label.trim(), accountId: account.accountId, authorityHash: account.authorityHash, subscription,
					createdAt: iso(now()), updatedAt: iso(now()), lastAttemptAt: null, lastAcceptedAt: null, lastAcceptedDate: null, lastResult: null, needsRenewal: false };
				state.devices.push(created); return created;
			});
			return publicDevice(device, account);
		},
		async removeDevice(id: string): Promise<void> {
			if (!/^[a-f0-9]{64}$/.test(id)) throw new StudyReminderError("not_found");
			store.mutate(state => {
				state.devices = state.devices.filter(device => device.id !== id);
				for (const job of state.jobs) if (job.deviceId === id && job.state === "pending") job.state = "cancelled";
			});
			abortActive(id);
		},
		async snooze(until: string | null, expectedRevision: number): Promise<StudyReminderStatus> {
			if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new StudyReminderError("invalid_preferences", "expectedRevision");
			if (until !== null && (typeof until !== "string" || !Number.isFinite(Date.parse(until)) || new Date(until).toISOString() !== until || Date.parse(until) <= now() || Date.parse(until) > now() + 7 * 86400_000)) throw new StudyReminderError("invalid_preferences", "snoozedUntil");
			store.mutate(state => {
				if (state.preferencesRevision !== expectedRevision) throw new StudyReminderError("revision_conflict");
				state.preferences.snoozedUntil = until; state.preferencesRevision++;
			});
			if (until !== null) for (const controller of active.values()) controller.abort();
			return getStatus();
		},
		async testDevice(id: string): Promise<StudyReminderTestResult> {
			const account = requireStudyReminderAuthority(await authority(), now());
			const bucket = Math.floor(now() / 60_000), jobId = sha(`test:${id}:${bucket}`);
			store.mutate(state => {
				prune(state, now());
				const device = state.devices.find(item => item.id === id);
				if (!device) throw new StudyReminderError("not_found");
				if (device.needsRenewal || !matchingAuthority(device, account)) throw new StudyReminderError("authority_unavailable");
				if (state.jobs.some(job => job.id === jobId)) return;
				if (state.jobs.length >= 4096 || state.jobs.filter(job => job.kind === "test" && Date.parse(job.createdAt) >= now() - 60_000).length >= 3) throw new StudyReminderError("rate_limited");
				state.jobs.push({ id: jobId, deviceId: id, accountId: account.accountId, authorityHash: account.authorityHash, kind: "test",
					localDate: studyReminderLocalTime(now(), state.preferences.timeZone).date, state: "pending", createdAt: iso(now()), expiresAt: iso(now() + 120_000), nextAttemptAt: iso(now()), attempts: 0 });
			});
			await sendJob(jobId); return receipt(jobId);
		},
		tick(): Promise<void> {
			if (tickPromise) return tickPromise;
			tickPromise = runTick().finally(() => { tickPromise = undefined; }); return tickPromise;
		},
		start(): void {
			if (interval) return;
			stopped = false;
			const invoke = () => { void this.tick().catch(() => { /* Keep app available; status/routes report typed storage/source failures. */ }); };
			invoke(); interval = setInterval(invoke, Math.max(1000, options.intervalMs ?? 30_000)); interval.unref();
		},
		stop(): void { stopped = true; clearInterval(interval); interval = undefined; for (const controller of active.values()) controller.abort(); },
	};
}
export type StudyReminderService = ReturnType<typeof createStudyReminderService>;
