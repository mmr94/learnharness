/** Public, transport-independent reminder contracts. No provider credentials or
 * PushSubscription endpoints ever cross the public status boundary. */
export type ReminderLocale = "fr" | "en";
export interface ReminderQuietHours { start: string; end: string }
export interface StudyReminderPreferences {
	enabled: boolean;
	/** Missing in existing profiles. Naming a topic on a lock screen is opt-in. */
	showConcept?: boolean;
	timeZone: string;
	/** No implicit sending time. Enabling reminders requires a chosen time. */
	timeHHmm: string | null;
	/** 0 = Sunday, matching Intl/Date; selection follows the configured zone. */
	days: number[];
	quietHours: ReminderQuietHours | null;
	locale: ReminderLocale;
	snoozedUntil: string | null;
}
export const DEFAULT_STUDY_REMINDER_PREFERENCES: Readonly<StudyReminderPreferences> = Object.freeze({
	enabled: false, timeZone: "Europe/Paris", timeHHmm: null,
	days: Object.freeze([0, 1, 2, 3, 4, 5, 6]) as unknown as number[],
	quietHours: null, locale: "fr", snoozedUntil: null,
});
export interface StudyPushSubscription {
	endpoint: string;
	expirationTime: number | null;
	keys: { p256dh: string; auth: string };
}
export interface StudyReminderAuthority {
	accountId: string;
	authorityHash: string;
	enabled: boolean;
	issuedAt: number;
	/** Absolute epoch milliseconds; supplied by the trusted account lease. */
	expiresAt: number;
}
export type ReminderAttemptResult = "accepted" | "failed" | "uncertain" | "expired" | "cancelled";
export type StudyReminderJobState = "pending" | "sending" | ReminderAttemptResult;
export interface StudyReminderTestResult { status: StudyReminderJobState; acceptedAt: string | null }
export interface StudyReminderDevice {
	id: string;
	label: string;
	createdAt: string;
	updatedAt: string;
	lastAttemptAt: string | null;
	lastAcceptedAt: string | null;
	lastResult: ReminderAttemptResult | null;
	/** A changed account authority requires an explicit device registration. */
	needsRenewal: boolean;
}
export interface StudyReminderStatus {
	preferences: StudyReminderPreferences;
	preferencesRevision: number;
	devices: StudyReminderDevice[];
	pendingCount: number;
	lastAcceptedAt: string | null;
	availability: "available" | "account_unavailable" | "source_unavailable";
}
export interface StudyReminderReadiness {
	duePropositions: number;
	newAvailable: number;
	nextDue: string | null;
	concept?: string;
}
export type StudyReminderErrorCode = "invalid_preferences" | "invalid_subscription" | "device_limit" |
	"not_found" | "storage_unavailable" | "authority_unavailable" | "source_unavailable" |
	"rate_limited" | "transport_unavailable" | "revision_conflict";
export class StudyReminderError extends Error {
	constructor(public readonly code: StudyReminderErrorCode, public readonly field?: string) {
		super(code); this.name = "StudyReminderError";
	}
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, names: string[]) => Object.keys(value).every(key => names.includes(key));
export function reminderMinute(value: string): number | null {
	if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
	return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
export function isReminderQuietMinute(minute: number, quiet: ReminderQuietHours | null): boolean {
	if (!quiet) return false;
	const start = reminderMinute(quiet.start), end = reminderMinute(quiet.end);
	if (start === null || end === null) return true; // corrupted input fails closed
	return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}
export function validReminderTimeZone(value: unknown): value is string {
	if (typeof value !== "string" || value.length > 100 || !value.length) return false;
	try { new Intl.DateTimeFormat("en", { timeZone: value }).format(0); return true; }
	catch { return false; }
}
export function parseStudyReminderPreferences(value: unknown): StudyReminderPreferences {
	const fail = (field?: string): never => { throw new StudyReminderError("invalid_preferences", field); };
	if (!record(value) || !exactKeys(value, ["enabled", "timeZone", "timeHHmm", "days", "quietHours", "locale", "snoozedUntil", "showConcept"])) return fail();
	if (value.showConcept !== undefined && typeof value.showConcept !== "boolean") return fail("showConcept");
	if (typeof value.enabled !== "boolean") return fail("enabled");
	if (!validReminderTimeZone(value.timeZone)) return fail("timeZone");
	if (value.timeHHmm !== null && (typeof value.timeHHmm !== "string" || reminderMinute(value.timeHHmm) === null)) return fail("timeHHmm");
	if (value.enabled && value.timeHHmm === null) return fail("timeHHmm");
	if (!Array.isArray(value.days) || value.days.length > 7 || !value.days.every(day => Number.isInteger(day) && day >= 0 && day <= 6) || new Set(value.days).size !== value.days.length || value.enabled && !value.days.length) return fail("days");
	let quietHours: ReminderQuietHours | null = null;
	if (value.quietHours !== null) {
		const quiet = value.quietHours;
		if (!record(quiet) || !exactKeys(quiet, ["start", "end"]) || typeof quiet.start !== "string" || typeof quiet.end !== "string" || reminderMinute(quiet.start) === null || reminderMinute(quiet.end) === null || quiet.start === quiet.end) return fail("quietHours");
		quietHours = { start: quiet.start, end: quiet.end };
	}
	if (value.enabled && typeof value.timeHHmm === "string" && isReminderQuietMinute(reminderMinute(value.timeHHmm)!, quietHours)) return fail("timeHHmm");
	if (value.locale !== "fr" && value.locale !== "en") return fail("locale");
	if (value.snoozedUntil !== null && (typeof value.snoozedUntil !== "string" || !Number.isFinite(Date.parse(value.snoozedUntil)) || new Date(value.snoozedUntil).toISOString() !== value.snoozedUntil)) return fail("snoozedUntil");
	return { enabled: value.enabled, ...(value.showConcept === true ? { showConcept: true } : {}), timeZone: value.timeZone, timeHHmm: value.timeHHmm as string | null,
		days: [...value.days].sort((a, b) => a - b), quietHours, locale: value.locale, snoozedUntil: value.snoozedUntil as string | null };
}

/** Fixed service operators, never a browser-supplied arbitrary destination.
 * Apple documents *.push.apple.com; Mozilla and FCM use these production hosts.
 * Edge's WNS service uses *.notify.windows.com. Paths remain opaque. */
export function allowedStudyPushEndpoint(value: unknown): value is string {
	if (typeof value !== "string" || value.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(value)) return false;
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port && url.port !== "443") return false;
		const host = url.hostname.toLowerCase();
		return host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com" ||
			/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.push\.apple\.com$/.test(host) ||
			/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.notify\.windows\.com$/.test(host);
	} catch { return false; }
}
function base64urlBytes(value: unknown, length: number, first?: number): boolean {
	if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
	try {
		const bytes = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
		return bytes.length === length && (first === undefined || bytes.charCodeAt(0) === first);
	} catch { return false; }
}
export function parseStudyPushSubscription(value: unknown): StudyPushSubscription {
	const fail = (): never => { throw new StudyReminderError("invalid_subscription"); };
	if (!record(value) || !exactKeys(value, ["endpoint", "expirationTime", "keys"]) || !allowedStudyPushEndpoint(value.endpoint) || !record(value.keys) || !exactKeys(value.keys, ["p256dh", "auth"])) return fail();
	if (!base64urlBytes(value.keys.p256dh, 65, 4) || !base64urlBytes(value.keys.auth, 16)) return fail();
	if (value.expirationTime !== null && value.expirationTime !== undefined && (typeof value.expirationTime !== "number" || !Number.isFinite(value.expirationTime) || value.expirationTime <= 0)) return fail();
	return { endpoint: value.endpoint, expirationTime: value.expirationTime as number | null ?? null,
		keys: { p256dh: value.keys.p256dh as string, auth: value.keys.auth as string } };
}

const formatters = new Map<string, Intl.DateTimeFormat>();
export function studyReminderLocalTime(now: number, timeZone: string): { date: string; minute: number; weekday: number } {
	let formatter = formatters.get(timeZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
		if (formatters.size >= 32) formatters.clear();
		formatters.set(timeZone, formatter);
	}
	const parts = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
	const date = `${parts.year}-${parts.month}-${parts.day}`;
	return { date, minute: Number(parts.hour) * 60 + Number(parts.minute), weekday: new Date(`${date}T12:00:00Z`).getUTCDay() };
}

/** Repeated sessions on the same day count once per half-hour. Require a
 * recurring pattern rather than suggesting an hour after a single visit. */
export function suggestedReminderTime(starts: readonly number[], now: number,
	preferences: Pick<StudyReminderPreferences, "timeZone" | "quietHours" | "days">): string | null {
	const { timeZone, quietHours, days } = preferences;
	if (!validReminderTimeZone(timeZone)) return null;
	const slots = new Map<number, Set<string>>();
	for (const start of starts) {
		if (!Number.isFinite(start) || start > now || start < now - 30 * 86400_000) continue;
		const { date, minute, weekday } = studyReminderLocalTime(start, timeZone);
		const slot = Math.floor(minute / 30) * 30;
		if (!days.includes(weekday) || isReminderQuietMinute(slot, quietHours) || isReminderQuietMinute(minute, quietHours)) continue;
		const dates = slots.get(slot) ?? new Set<string>();
		dates.add(date);
		slots.set(slot, dates);
	}
	const top = [...slots].sort((a, b) => b[1].size - a[1].size);
	const best = top[0];
	if (!best || best[1].size < 3 || best[1].size === top[1]?.[1].size) return null;
	return [Math.floor(best[0] / 60), best[0] % 60].map(n => String(n).padStart(2, "0")).join(":");
}
