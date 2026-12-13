"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { HostDialog } from "@/components/host-dialog";
import { useLocale, useTranslate } from "@/components/i18n";
import { Button } from "@/components/ui/button";
import { shortReviewApi, type ShortReviewApi } from "@/components/review/api";
import { SettingsGroup, SettingsRow, Toggle } from "./controls";
import {
	DEFAULT_STUDY_REMINDER_PREFERENCES, parseStudyReminderPreferences, suggestedReminderTime,
	type StudyReminderDevice, type StudyReminderPreferences, type StudyReminderStatus,
} from "@/src/core";
import {
	createBrowserStudyPushRuntime, disableStudyPushDevice, enableStudyPushDevice,
	inspectStudyPushDevice, parseStudyReminderStatus, studyPushApi,
	type StudyPushApi, type StudyPushDeviceState, type StudyPushRuntime,
} from "@/lib/study-push-client";

const INPUT = "min-h-11 w-full rounded-md border border-border bg-background px-3 font-prose text-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const ACTION = "min-h-11 cursor-pointer whitespace-normal max-[928px]:h-auto max-[928px]:max-w-full";
const DAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

interface ReminderDraft {
	enabled: boolean;
	showConcept?: boolean;
	timeZone: string;
	timeHHmm: string;
	days: number[];
	quiet: boolean;
	quietStart: string;
	quietEnd: string;
	locale: "fr" | "en";
	snoozedUntil: string | null;
}
const toDraft = (preferences: StudyReminderPreferences): ReminderDraft => ({
	...preferences, showConcept: preferences.showConcept === true, days: [...preferences.days], timeHHmm: preferences.timeHHmm ?? "",
	quiet: preferences.quietHours !== null, quietStart: preferences.quietHours?.start ?? "", quietEnd: preferences.quietHours?.end ?? "",
});

export function reminderDraftPreferences(draft: ReminderDraft): StudyReminderPreferences {
	return parseStudyReminderPreferences({
		enabled: draft.enabled, showConcept: draft.showConcept === true, timeZone: draft.timeZone.trim(), timeHHmm: draft.timeHHmm || null,
		days: [...draft.days].sort((a, b) => a - b), quietHours: draft.quiet ? { start: draft.quietStart, end: draft.quietEnd } : null,
		locale: draft.locale, snoozedUntil: draft.snoozedUntil,
	});
}

function errorFields(error: unknown): { code: string; field?: string } {
	if (!error || typeof error !== "object") return { code: "request_failed" };
	const record = error as { code?: unknown; field?: unknown };
	return { code: typeof record.code === "string" ? record.code : "request_failed", field: typeof record.field === "string" ? record.field : undefined };
}
export function reminderErrorMessage(code: string): string {
	switch (code) {
		case "auth_required": return "Your session has changed. Sign in again.";
		case "revision_conflict": return "The reminder schedule changed on another device. Your edits are still here. Reload the saved schedule before saving again.";
		case "permission_denied": return "Notifications are blocked in this browser. Change the site's notification permission in your browser settings to enable them.";
		case "permission_dismissed": return "No notification permission was granted. Reminders remain unchanged on this device.";
		case "subscription_changed": return "This device uses an older notification connection. Disable this device, then enable it again.";
		case "device_limit": return "The device limit has been reached. Disable reminders on an unused device first.";
		case "authority_unavailable": return "Reminders need a verified hosted account. Sign in to the hosted app and retry.";
		case "source_unavailable": return "Enable Flashcards in Extensions before scheduling review reminders.";
		case "rate_limited": return "Please wait a moment before trying another test notification.";
		case "invalid_preferences": return "Check the reminder time, days and time zone. The chosen time must be outside quiet hours.";
		case "request_timeout": return "The request timed out. Check the saved state before trying again.";
		case "invalid_subscription": return "The notification connection could not be used. Disable this device, then enable it again.";
		case "request_cancelled": return "The request was cancelled. Check the saved state before trying again.";
		case "invalid_response": return "The reminder service returned an invalid response. Your edits are still here. Check the saved state before trying again.";
		default: return "The reminder service could not be reached. Your edits are still here; retry when connected.";
	}
}

export function reminderDate(value: string | null, locale: "fr" | "en", timeZone: string): string | null {
	if (!value || !Number.isFinite(Date.parse(value))) return null;
	try { return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(value)); }
	catch { return null; }
}

export interface RemindersSectionRuntime {
	api?: StudyPushApi;
	reviews?: Pick<ShortReviewApi, "list">;
	browser?: StudyPushRuntime;
	now?: () => number;
}
interface RemovalTarget { id: string; label: string; current: boolean }

/** General settings keep a compact summary. The canonical nested dialog owns
 * unsaved-change recovery instead of losing a draft when settings are closed. */
export function RemindersSection({ runtime }: { runtime?: RemindersSectionRuntime } = {}) {
	const tr = useTranslate();
	const { locale } = useLocale();
	const api = runtime?.api ?? studyPushApi;
	const browser = useMemo(() => runtime?.browser ?? createBrowserStudyPushRuntime(), [runtime?.browser]);
	const now = runtime?.now ?? Date.now;
	const id = useId();
	const [open, setOpen] = useState(false);
	const [status, setStatus] = useState<StudyReminderStatus | null>(null);
	const [statusTrusted, setStatusTrusted] = useState(false);
	const [draft, setDraft] = useState<ReminderDraft>(() => toDraft({ ...DEFAULT_STUDY_REMINDER_PREFERENCES, days: [...DEFAULT_STUDY_REMINDER_PREFERENCES.days] }));
	const [draftRevision, setDraftRevision] = useState(0);
	const [deviceState, setDeviceState] = useState<StudyPushDeviceState | null>(null);
	const [deviceLabel, setDeviceLabel] = useState("");
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<{ code: string; field?: string } | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [discard, setDiscard] = useState(false);
	const [removal, setRemoval] = useState<RemovalTarget | null>(null);
	const [removalPartial, setRemovalPartial] = useState(false);
	const readController = useRef<AbortController | null>(null);
	const writeController = useRef<AbortController | null>(null);
	const pending = useRef(false);
	const dirtyRef = useRef(false);
	const mounted = useRef(true);
	const keepEditing = useRef<HTMLButtonElement>(null);
	const closeButton = useRef<HTMLButtonElement>(null);
	const removalCancel = useRef<HTMLButtonElement>(null);
	const form = useRef<HTMLFormElement>(null);
	const baseline = status ? toDraft(status.preferences) : toDraft({ ...DEFAULT_STUDY_REMINDER_PREFERENCES, days: [...DEFAULT_STUDY_REMINDER_PREFERENCES.days] });
	const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
	dirtyRef.current = dirty;
	const available = statusTrusted && status?.availability === "available";
	const reviews = runtime ? runtime.reviews : shortReviewApi;
	const [starts, setStarts] = useState<number[]>([]);
	useEffect(() => {
		if (!open || !available || !reviews) return;
		const controller = new AbortController();
		void reviews.list({ limit: 50, signal: controller.signal }).then(page => {
			const times = page.items.filter(item => item.counts.reviewed > 0).map(item => Date.parse(item.createdAt));
			if (!controller.signal.aborted) setStarts(times);
		}).catch(() => { /* An optional suggestion must never prevent manual scheduling. */ });
		return () => { controller.abort(); setStarts([]); };
	}, [open, available, reviews]);
	const suggested = starts.length ? suggestedReminderTime(starts, now(), {
		days: draft.days, timeZone: draft.timeZone.trim(),
		quietHours: draft.quiet ? { start: draft.quietStart, end: draft.quietEnd } : null,
	}) : null;
	const current = deviceState?.device ?? null;
	const support = deviceState?.support ?? browser.support();
	const linked = Boolean(current && !current.needsRenewal && deviceState?.subscriptionPresent && support.permission === "granted");

	const acceptStatus = useCallback((value: unknown, reset: boolean) => {
		const next = parseStudyReminderStatus(value);
		setStatus(next);
		setStatusTrusted(true);
		if (reset || !dirtyRef.current) {
			setDraft(toDraft(next.preferences));
			setDraftRevision(next.preferencesRevision);
			dirtyRef.current = false;
		}
		return next;
	}, []);
	const refresh = useCallback(async (reset = false, clearError = false) => {
		if (!mounted.current || pending.current) return;
		readController.current?.abort();
		const controller = new AbortController();
		readController.current = controller;
		setLoading(true);
		try {
			const response = await api.status(controller.signal);
			if (controller.signal.aborted || !mounted.current) return;
			const next = acceptStatus(response, reset);
			try {
				const device = await inspectStudyPushDevice(browser, next.devices, controller.signal);
				if (!controller.signal.aborted && mounted.current) setDeviceState(device);
			} catch {
				if (!controller.signal.aborted && mounted.current) setDeviceState({ support: browser.support(), deviceId: null, device: null, subscriptionPresent: false });
			}
			if ((reset || clearError) && !controller.signal.aborted && mounted.current) setError(null);
		} catch (failure) {
			if (!controller.signal.aborted && mounted.current) { setStatusTrusted(false); setError(errorFields(failure)); }
		} finally {
			if (!controller.signal.aborted && mounted.current) setLoading(false);
		}
	}, [api, browser, acceptStatus]);

	useEffect(() => {
		mounted.current = true;
		void refresh();
		const onVisible = () => { if (document.visibilityState !== "hidden") void refresh(); };
		window.addEventListener("focus", onVisible);
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			mounted.current = false;
			readController.current?.abort(); writeController.current?.abort();
			window.removeEventListener("focus", onVisible);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [refresh]);
	useEffect(() => {
		if (!dirty) return;
		const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [dirty]);
	useEffect(() => { if (discard) keepEditing.current?.focus(); }, [discard]);

	const change = <K extends keyof ReminderDraft>(field: K, value: ReminderDraft[K]) => {
		setDraft(previous => ({ ...previous, [field]: value })); setError(null); setNotice(null);
	};
	const start = (kind: string) => {
		if (pending.current || !statusTrusted) return null;
		pending.current = true;
		readController.current?.abort();
		setLoading(false); setBusy(kind); setError(null); setNotice(null);
		const controller = new AbortController(); writeController.current = controller;
		return controller;
	};
	const finish = () => { pending.current = false; if (mounted.current) setBusy(null); };
	const requestClose = () => {
		if (pending.current) return "blocked" as const;
		if (discard) { setDiscard(false); closeButton.current?.focus(); return "handled-without-close" as const; }
		if (dirty) { setDiscard(true); return "handled-without-close" as const; }
		setOpen(false); return "closed" as const;
	};
	const report = (failure: unknown) => {
		if (!mounted.current || writeController.current?.signal.aborted) return;
		const fields = errorFields(failure); setError(fields);
		if (fields.code === "invalid_response") setStatusTrusted(false);
		if (fields.field) {
			const selector = fields.field === "days" ? "fieldset[name='days'] input" : `[name="${fields.field.replace(/[^a-zA-Z]/g, "")}"]`;
			form.current?.querySelector<HTMLElement>(selector)?.focus();
		}
	};
	async function save(event: FormEvent) {
		event.preventDefault();
		if (!status || !available || pending.current) return;
		let preferences: StudyReminderPreferences;
		try { preferences = reminderDraftPreferences(draft); }
		catch (failure) { report(failure); return; }
		const controller = start("save"); if (!controller) return;
		try {
			const next = await api.savePreferences(preferences, draftRevision, controller.signal);
			if (!controller.signal.aborted && mounted.current) { acceptStatus(next, true); setNotice("Reminder schedule saved."); }
		} catch (failure) { report(failure); }
		finally { finish(); }
	}
	async function enable() {
		if (!available || !status?.preferences.enabled || !support.supported || support.permission === "denied" || pending.current || dirty) return;
		const controller = start("enable"); if (!controller) return;
		// This call is deliberately before any await: Safari requires the
		// permission request to remain in the original button activation.
		const operation = enableStudyPushDevice(browser, api, deviceLabel || tr("This device"), controller.signal);
		try {
			await operation;
			if (!controller.signal.aborted && mounted.current) setNotice("Reminders enabled on this device.");
		} catch (failure) { report(failure); }
		finally { finish(); if (mounted.current) void refresh(); }
	}
	async function postpone(until: string | null) {
		if (!status || dirty) return;
		const controller = start("snooze"); if (!controller) return;
		try {
			const next = await api.snooze(until, status.preferencesRevision, controller.signal);
			if (!controller.signal.aborted && mounted.current) { acceptStatus(next, true); setNotice(until ? "Reminders postponed." : "Reminders resumed."); }
		} catch (failure) { report(failure); }
		finally { finish(); }
	}
	async function sendTest() {
		if (!current || !linked || !available) return;
		const controller = start("test"); if (!controller) return;
		try {
			const result = await api.testDevice(current.id, controller.signal);
			if (!controller.signal.aborted && mounted.current) setNotice(result.status === "accepted"
				? "Test accepted by the notification service. Delivery is not confirmed."
				: result.status === "pending" || result.status === "sending" ? "Test notification queued. Delivery is not confirmed."
				: result.status === "uncertain" ? "Test delivery is uncertain. Check the device before trying again."
				: "The test notification could not be sent. Check your connection and permission before retrying.");
		} catch (failure) { report(failure); }
		finally { finish(); }
	}
	async function remove() {
		if (!removal) return;
		const target = removal;
		const controller = start("remove"); if (!controller) return;
		try {
			if (target.current) {
				const result = await disableStudyPushDevice(browser, api, target.id, controller.signal);
				if (!result.serverRemoved || !result.browserUnsubscribed) {
					if (mounted.current && !controller.signal.aborted) {
						setRemovalPartial(true);
						setNotice(result.serverRemoved ? "Server reminders are off. The browser subscription could not be removed; retry disabling this device."
							: result.browserUnsubscribed ? "This browser is unsubscribed. The server could not confirm removal; retry disabling this device."
								: "Removal could not be confirmed on both the server and browser. Retry to finish disabling this device.");
					}
					return;
				}
			} else await api.removeDevice(target.id, controller.signal);
			if (mounted.current && !controller.signal.aborted) { setRemoval(null); setRemovalPartial(false); setNotice("Reminders disabled on the selected device."); }
		} catch (failure) { report(failure); }
		finally { finish(); if (mounted.current) void refresh(); }
	}
	const fieldError = (field: string) => error?.code === "invalid_preferences" && error.field === field;
	const fieldDescription = (field: string) => fieldError(field) ? `${id}-error` : undefined;
	const snoozed = reminderDate(status?.preferences.snoozedUntil ?? null, locale, status?.preferences.timeZone ?? "Europe/Paris");
	const permissionHelp = !support.supported
		? support.reason === "install_required" ? "On iPhone or iPad, add this app to the Home Screen and open it there before enabling notifications."
			: support.reason === "desktop" ? "Use the hosted web app on your phone or browser for review notifications."
				: support.reason === "insecure" ? "Review notifications require a secure HTTPS connection."
					: "This browser does not support review notifications. You can still review in the app."
		: support.permission === "denied" ? reminderErrorMessage("permission_denied") : null;
	const unavailableHelp = status?.availability === "account_unavailable" ? reminderErrorMessage("authority_unavailable")
		: status?.availability === "source_unavailable" ? reminderErrorMessage("source_unavailable") : null;
	const currentId = deviceState?.deviceId;

	return <SettingsGroup label="Review reminders" testid="review-reminders">
		<SettingsRow label="Review reminders" hint={loading ? tr("Loading reminder settings…") : status?.preferences.enabled ? tr("Enabled for the selected days and time") : tr("Optional reminders for exercises and cards")}>
			<Button type="button" variant="outline" className={ACTION} onClick={() => { setOpen(true); setNotice(null); void refresh(); }}>{tr("Configure reminders")}</Button>
		</SettingsRow>
		{error && !open && <p role="alert" className="font-prose text-sm text-(--lh-error)">{tr(reminderErrorMessage(error.code))}</p>}
		<HostDialog open={open} onClose={requestClose} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`}
			frame={<div data-testid="reminder-dialog" className="mx-2 flex max-h-[calc(var(--lh-mobile-height,100dvh)-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-md border border-border bg-card font-ui shadow-xl" />}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 px-2 py-4 max-[928px]:bottom-auto max-[928px]:h-[var(--lh-mobile-height,100dvh)]" }}>
			<header className="shrink-0 border-b border-border px-4 py-3">
				<h2 id={`${id}-title`} className="font-prose text-lg font-semibold">{tr("Review reminders")}</h2>
				<p id={`${id}-description`} className="mt-1 font-prose text-sm leading-relaxed text-muted-foreground">{tr("Choose when to be reminded, then enable notifications on each device. No AI is used to send reminders.")}</p>
			</header>
			<div className="min-h-0 overflow-y-auto px-4 py-3" tabIndex={0} inert={discard}>
				<div className="min-h-6 font-prose text-sm" role="status" aria-live="polite">
					{loading ? tr("Loading reminder settings…") : busy === "enable" ? tr("Choose a notification permission in your browser if asked…") : busy ? tr("Saving…") : notice ? tr(notice) : null}
				</div>
				{error && <div id={`${id}-error`} role="alert" className="my-2 font-prose text-sm leading-relaxed text-(--lh-error)">
					<p>{tr(reminderErrorMessage(error.code))}</p>
					{error.code === "revision_conflict" && <Button type="button" variant="outline" className={`mt-2 ${ACTION}`} disabled={busy !== null} onClick={() => setDiscard(true)}>{tr("Reload saved schedule")}</Button>}
					{["network_error", "request_timeout", "request_failed", "storage_unavailable", "transport_unavailable", "invalid_response"].includes(error.code) && <Button type="button" variant="outline" className={`mt-2 ${ACTION}`} disabled={busy !== null} onClick={() => void refresh(false, true)}>{tr("Check saved state")}</Button>}
				</div>}
				{unavailableHelp && <p className="my-2 font-prose text-sm leading-relaxed text-muted-foreground">{tr(unavailableHelp)}</p>}
				{!status && !loading && <Button type="button" variant="outline" className={ACTION} onClick={() => void refresh(false, true)}>{tr("Retry")}</Button>}
				<form id={`${id}-form`} ref={form} noValidate onSubmit={event => void save(event)}>
					<fieldset disabled={!status || !available || busy !== null} className="space-y-4 disabled:opacity-60">
						<SettingsRow label="Enable review reminders" hint="At most one reminder per device each day when exercises or cards are ready.">
							<Toggle touchTarget disabled={!status || !available || busy !== null} checked={draft.enabled} label="Enable review reminders" onChange={value => change("enabled", value)} />
						</SettingsRow>
						<SettingsRow label="Show the concept on the lock screen" hint="Anyone who can see your notifications on a linked device may see the concept name.">
							<Toggle touchTarget disabled={!status || !available || busy !== null} checked={draft.showConcept === true} label="Show the concept on the lock screen" onChange={value => change("showConcept", value)} />
						</SettingsRow>
						<div className="grid gap-4 sm:grid-cols-2">
							<div><label htmlFor={`${id}-time`} className="mb-1 block font-prose text-sm">{tr("Reminder time")}</label>
								<input id={`${id}-time`} name="timeHHmm" type="time" lang={locale} value={draft.timeHHmm} onChange={event => change("timeHHmm", event.target.value)} className={INPUT} aria-invalid={fieldError("timeHHmm") || undefined} aria-describedby={fieldDescription("timeHHmm")} />
								{suggested && suggested !== draft.timeHHmm && <Button type="button" variant="ghost" className={ACTION} onClick={() => change("timeHHmm", suggested)}>{tr("Use my usual review time ({time})", { time: suggested })}</Button>}
							</div>
							<div><label htmlFor={`${id}-zone`} className="mb-1 block font-prose text-sm">{tr("Time zone")}</label>
								<input id={`${id}-zone`} name="timeZone" type="text" spellCheck={false} value={draft.timeZone} onChange={event => change("timeZone", event.target.value)} className={INPUT} aria-invalid={fieldError("timeZone") || undefined} aria-describedby={fieldError("timeZone") ? `${id}-error` : `${id}-zone-help`} />
								<p id={`${id}-zone-help`} className="mt-1 font-prose text-xs text-muted-foreground">{tr("For example: Europe/Paris")}</p>
								<Button type="button" variant="ghost" className={ACTION} onClick={() => { const zone = browser.timeZone(); if (zone) change("timeZone", zone); }}>{tr("Use this device's time zone")}</Button>
							</div>
						</div>
						<fieldset name="days" aria-invalid={fieldError("days") || undefined} aria-describedby={fieldDescription("days")}>
							<legend className="font-prose text-sm">{tr("Reminder days")}</legend>
							<div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">{DAY_ORDER.map(day => <label key={day} className="flex min-h-11 cursor-pointer items-center gap-2 font-prose text-sm">
								<input type="checkbox" className="size-4 accent-primary" checked={draft.days.includes(day)} onChange={event => change("days", event.target.checked ? [...draft.days, day].sort() : draft.days.filter(value => value !== day))} />{tr(DAY_LABELS[day]!)}
							</label>)}</div>
						</fieldset>
						<SettingsRow label="Quiet hours" hint="No reminder is sent during these hours."><Toggle touchTarget disabled={!status || !available || busy !== null} checked={draft.quiet} label="Quiet hours" onChange={value => change("quiet", value)} /></SettingsRow>
						{draft.quiet && <div className="grid gap-4 sm:grid-cols-2">
							<div><label htmlFor={`${id}-quiet-start`} className="mb-1 block font-prose text-sm">{tr("Quiet hours start")}</label><input id={`${id}-quiet-start`} name="quietHours" type="time" lang={locale} value={draft.quietStart} onChange={event => change("quietStart", event.target.value)} className={INPUT} aria-invalid={fieldError("quietHours") || undefined} aria-describedby={fieldDescription("quietHours")} /></div>
							<div><label htmlFor={`${id}-quiet-end`} className="mb-1 block font-prose text-sm">{tr("Quiet hours end")}</label><input id={`${id}-quiet-end`} name="quietHours" type="time" lang={locale} value={draft.quietEnd} onChange={event => change("quietEnd", event.target.value)} className={INPUT} aria-invalid={fieldError("quietHours") || undefined} aria-describedby={fieldDescription("quietHours")} /></div>
						</div>}
						<div><label htmlFor={`${id}-language`} className="mb-1 block font-prose text-sm">{tr("Notification language")}</label>
							<select id={`${id}-language`} name="locale" value={draft.locale} onChange={event => change("locale", event.target.value === "en" ? "en" : "fr")} className={INPUT}><option value="fr">Français</option><option value="en">English</option></select>
						</div>
					</fieldset>
				</form>
				<div className="mt-5 border-t border-border/60 pt-4">
					<h3 className="font-prose text-base font-semibold">{tr("This device")}</h3>
					<p className="mt-1 font-prose text-sm leading-relaxed text-muted-foreground">{tr("To stop reminders on this device, turn them off here. Signing out does not unsubscribe this device.")}</p>
					{permissionHelp && <p className="mt-2 font-prose text-sm leading-relaxed text-muted-foreground">{tr(permissionHelp)}</p>}
					{!linked && <><label htmlFor={`${id}-label`} className="mb-1 mt-3 block font-prose text-sm">{tr("Device name")}</label><input id={`${id}-label`} type="text" autoComplete="off" maxLength={80} value={deviceLabel} onChange={event => setDeviceLabel(event.target.value)} placeholder={tr("For example: My phone")} disabled={busy !== null || !available} className={INPUT} /></>}
					<p className="mt-2 font-prose text-sm">{tr(linked ? "Reminders are enabled on this device." : current?.needsRenewal ? "Sign-in details changed. Enable this device again to renew its reminders." : "This device is not enabled for reminders.")}</p>
					{(!status?.preferences.enabled || dirty) && <p className="mt-1 font-prose text-xs text-muted-foreground">{tr("Save an enabled schedule before enabling this device or sending a test.")}</p>}
					<div className="mt-2 flex flex-wrap gap-2">
						{!linked && <Button type="button" className={ACTION} disabled={busy !== null || !available || !status?.preferences.enabled || !support.supported || support.permission === "denied" || dirty} onClick={() => void enable()}>{tr(current?.needsRenewal ? "Renew reminders on this device" : "Enable on this device")}</Button>}
						{currentId && <Button type="button" variant="outline" className={ACTION} disabled={busy !== null || !statusTrusted} onClick={() => { setError(null); setRemoval({ id: currentId, label: current?.label ?? tr("This device"), current: true }); setRemovalPartial(false); }}>{tr("Disable on this device")}</Button>}
						{linked && <Button type="button" variant="outline" className={ACTION} disabled={busy !== null || !available || !status?.preferences.enabled || dirty} onClick={() => void sendTest()}>{tr("Send a test notification")}</Button>}
					</div>
					{status?.preferences.enabled && <div className="mt-3 flex flex-wrap items-center gap-2">
						{snoozed && <p className="font-prose text-sm">{tr("Reminders postponed until {date}", { date: snoozed })}</p>}
						<Button type="button" variant="ghost" className={ACTION} disabled={busy !== null || !available || dirty} onClick={() => void postpone(snoozed ? null : new Date(now() + 24 * 60 * 60 * 1000).toISOString())}>{tr(snoozed ? "Resume reminders" : "Postpone for 24 hours")}</Button>
					</div>}
					<p className="mt-3 font-prose text-xs leading-relaxed text-muted-foreground">{tr("Reminders never include your answers or mistakes. Delivery depends on your browser, device and network.")}</p>
				</div>
				{Boolean(status?.devices.length) && <div className="mt-5 border-t border-border/60 pt-4">
					<h3 className="font-prose text-base font-semibold">{tr("Enabled devices")}</h3>
					<ul className="mt-2 divide-y divide-border/60">{status!.devices.map(device => <li key={device.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
						<div className="min-w-0 flex-1"><p className="break-words font-prose text-sm">{device.label}{device.id === currentId && <span className="text-muted-foreground"> · {tr("This device")}</span>}</p>
							{device.needsRenewal && <p className="font-prose text-xs text-muted-foreground">{tr("Needs to be enabled again after sign-in details changed")}</p>}
							{device.lastAcceptedAt && <p className="font-prose text-xs text-muted-foreground">{tr("Last accepted by notification service: {date}", { date: reminderDate(device.lastAcceptedAt, locale, status!.preferences.timeZone) ?? "—" })}</p>}
						</div>
						<Button type="button" variant="outline" className={ACTION} disabled={busy !== null || !statusTrusted} aria-label={tr("Disable reminders on {device}", { device: device.label })} onClick={() => { setError(null); setRemoval({ id: device.id, label: device.label, current: device.id === currentId }); setRemovalPartial(false); }}>{tr("Disable reminders")}</Button>
					</li>)}</ul>
				</div>}
			</div>
			<footer className="shrink-0 border-t border-border px-4 pb-[max(1rem,var(--lh-safe-bottom))] pt-3">
				{discard ? <div className="space-y-2"><p role="status" className="font-prose text-sm">{tr("Discard unsaved reminder changes?")}</p><div className="flex flex-wrap justify-end gap-2">
					<Button ref={keepEditing} type="button" variant="outline" className={ACTION} onClick={() => setDiscard(false)}>{tr("Keep editing")}</Button>
					<Button type="button" variant="destructive" className={ACTION} onClick={() => { if (status) { setDraft(toDraft(status.preferences)); setDraftRevision(status.preferencesRevision); } setDiscard(false); setError(null); if (error?.code === "revision_conflict") void refresh(true); else setOpen(false); }}>{tr("Discard changes")}</Button>
				</div></div> : <div className="flex flex-wrap justify-end gap-2">
					<Button ref={closeButton} type="button" variant="outline" className={ACTION} disabled={busy !== null} onClick={requestClose}>{tr("Close")}</Button>
					<Button type="submit" form={`${id}-form`} className={ACTION} disabled={!status || !available || busy !== null || !dirty} aria-busy={busy === "save"}>{tr("Save reminder schedule")}</Button>
				</div>}
			</footer>
		</HostDialog>
		<HostDialog open={removal !== null} onClose={() => { if (pending.current) return "blocked"; setRemoval(null); setRemovalPartial(false); return "closed"; }} initialFocusRef={removalCancel} aria-labelledby={`${id}-remove-title`} aria-describedby={`${id}-remove-description`}
			frame={<div className="mx-3 w-full max-w-md rounded-md border border-border bg-card p-4 font-prose shadow-xl" />}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 px-2 py-4 max-[928px]:bottom-auto max-[928px]:h-[var(--lh-mobile-height,100dvh)]" }}>
			<h3 id={`${id}-remove-title`} className="break-words text-lg font-semibold">{tr("Disable reminders on {device}?", { device: removal?.label ?? "" })}</h3>
			<p id={`${id}-remove-description`} className="mt-2 text-sm leading-relaxed text-muted-foreground">{tr("Scheduled reminders will stop on this device. You can enable them again later. A notification already sent may still arrive.")}</p>
			{removalPartial && <p role="alert" className="mt-3 text-sm leading-relaxed text-(--lh-error)">{tr(notice ?? "Removal could not be confirmed on both the server and browser. Retry to finish disabling this device.")}</p>}
			{error && !removalPartial && <p role="alert" className="mt-3 text-sm text-(--lh-error)">{tr(reminderErrorMessage(error.code))}</p>}
			<div className="mt-4 flex flex-wrap justify-end gap-2">
				<Button ref={removalCancel} type="button" variant="outline" className={ACTION} disabled={busy !== null} onClick={() => setRemoval(null)}>{tr("Cancel")}</Button>
				<Button type="button" variant="destructive" className={ACTION} disabled={busy !== null || !statusTrusted} aria-busy={busy === "remove"} onClick={() => void remove()}>{tr(removalPartial ? "Retry disabling" : "Disable reminders")}</Button>
			</div>
		</HostDialog>
	</SettingsGroup>;
}
