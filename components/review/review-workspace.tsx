"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, Clock3, Pause, Play, RefreshCw, Square } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { useSidebar } from "@/components/sidebar";
import { HostMarkdown } from "@/components/host-markdown";
import { Button, buttonVariants } from "@/components/ui/button";
import { BrailleSpinner } from "@/components/braille-spinner";
import { useLocale, useTranslate } from "@/components/i18n";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { localeTag } from "@/lib/i18n";
import type { ShortReviewMinutes, ShortReviewRating, ShortReviewSession, ShortReviewSummary } from "@/src/core";
import { shortReviewApi, type ShortReviewApi } from "./api";
import { createShortReviewController, remainingReviewMs, reviewClock, reviewErrorMessage, type ReviewUiState } from "./controller";
import { ReviewQuiz } from "./review-quiz";

const touchButton = "min-h-11 cursor-pointer whitespace-normal px-4 py-2 text-sm";
const textLink = "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md text-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const ratings: ReadonlyArray<{ rating: ShortReviewRating; label: string; hint: string }> = [
	{ rating: 1, label: "Again", hint: "I could not recall it" },
	{ rating: 2, label: "Hard", hint: "I recalled it with difficulty" },
	{ rating: 3, label: "Good", hint: "I recalled it" },
	{ rating: 4, label: "Easy", hint: "I recalled it easily" },
];

function updateReviewLocation(id: string | null) {
	const url = new URL(window.location.href);
	if (url.pathname !== "/review" && url.pathname !== "/review/") return;
	url.searchParams.delete("minutes");
	if (id) url.searchParams.set("session", id); else url.searchParams.delete("session");
	window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

function statusLabel(session: ShortReviewSummary): string {
	if (session.status === "completed") return "Completed";
	if (session.status === "paused") return "Paused";
	return "In progress";
}

function resumableReview(sessions: readonly ShortReviewSummary[]) {
	return sessions.find(item => item.status === "active") ??
		(sessions[0]?.status === "paused" ? sessions[0] : null);
}

function canSelectCard(session: ShortReviewSession | null) {
	return session?.status === "active" && !session.current && !session.pendingRating && !session.issue && !session.budgetReached;
}

function sessionHref(session: ShortReviewSummary) {
	return `/review?session=${encodeURIComponent(session.id)}${session.sheetId ? `&sheetId=${encodeURIComponent(session.sheetId)}` : ""}`;
}

function pauseMessage(session: ShortReviewSession): string {
	if (session.pauseReason === "restart") return "The server restarted. Your saved ratings are kept; resume when you are ready.";
	if (session.pauseReason === "idle" || session.pauseReason === "hidden") return "Activity paused while you were away. Your saved ratings are kept.";
	if (session.pauseReason === "uncertain-rating") return "Check the pending rating before continuing.";
	return "Your place is saved. Resume when you are ready.";
}

function issueMessage(code: string): string {
	if (code === "rating-uncertain") return "The rating result is uncertain. Check what was saved before continuing.";
	if (code === "rating-not-recorded") return "The rating was not saved. Load the card again before assessing it.";
	if (code === "card-refresh-required") return "The previous card has expired. Load it again; no new rating was added.";
	return "Flashcards is temporarily unavailable. Your session is saved.";
}

/** Session controls remain mounted across locale changes. Only interface copy
 * follows the active locale, never the learner's material. */
export function ReviewWorkspace({ initialSessionId, sheetId, quickStart = false, api = shortReviewApi, onSessionChange = updateReviewLocation, renderMarkdown }: {
	initialSessionId?: string;
	quickStart?: boolean;
	sheetId?: string;
	api?: ShortReviewApi;
	onSessionChange?: (id: string | null) => void;
	/** A component fixture may use plain text; production always uses HostMarkdown. */
	renderMarkdown?: (text: string) => ReactNode;
}) {
	const { locale } = useLocale();
	const { mobile } = useSidebar();
	const tr = useTranslate();
	const workspace = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const question = useRef<HTMLElement>(null);
	const answer = useRef<HTMLElement>(null);
	const focusTarget = useRef<HTMLHeadingElement>(null);
	const [budget, setBudget] = useState<ShortReviewMinutes>(quickStart ? 3 : 5);
	const [clock, setClock] = useState(0);
	const controller = useMemo(() => createShortReviewController({ api, selection: sheetId ? { sheetId } : {}, onSessionChange }), [api, sheetId, onSessionChange, initialSessionId, quickStart]);
	const consumed = useRef<typeof controller | null>(null);
	const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
	const current = state.session;
	const card = current?.current;
	const isQuiz = Boolean(card?.quiz);
	const preparing = Boolean(current?.preparingQuizzes && canSelectCard(current));
	const pendingChoice = state.pending?.kind === "act" && state.pending.command.action === "reveal" ? state.pending.command.choice : undefined;
	const loadingRef = useRef(false);
	const markdown = (text: string) => renderMarkdown ? renderMarkdown(text) : <HostMarkdown text={text} />;
	const number = useMemo(() => new Intl.NumberFormat(localeTag(locale)), [locale]);
	const date = useMemo(() => new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "medium", timeStyle: "short" }), [locale]);
	const displayDate = (value: string) => Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "—";

	useEffect(() => { document.title = `${tr("Quick review")} — LearnHarness`; }, [tr]);
	useEffect(() => {
		controller.activate();
		void controller.load(initialSessionId);
		return () => { controller.requestHiddenPause(); controller.deactivate(); };
	}, [controller, initialSessionId]);
	useEffect(() => {
		// During preparation, polling replaces the heartbeat. Use the latest
		// snapshot so a pause, pending retry or newly dealt card takes priority.
		const timer = setInterval(() => {
			const value = controller.getSnapshot();
			const session = value.session;
			if (document.visibilityState === "hidden" || session?.status !== "active" || value.busy || value.pending) return;
			if (preparing) {
				if (session.preparingQuizzes && canSelectCard(session) && !value.loading && !value.refreshing && !value.error) void controller.act("next");
			} else if (!session.preparingQuizzes) void controller.act("heartbeat");
		}, preparing ? 2000 : 5000);
		return () => clearInterval(timer);
	}, [controller, preparing]);
	useEffect(() => {
		const tick = setInterval(() => setClock(Date.now()), 1000);
		const hidden = () => {
			if (document.visibilityState === "hidden") controller.requestHiddenPause();
			else void controller.refresh();
		};
		const pagehide = () => controller.requestHiddenPause();
		const focus = () => { if (document.visibilityState !== "hidden") void controller.refresh(); };
		document.addEventListener("visibilitychange", hidden);
		window.addEventListener("pagehide", pagehide);
		window.addEventListener("focus", focus);
		return () => {
			clearInterval(tick);
			document.removeEventListener("visibilitychange", hidden);
			window.removeEventListener("pagehide", pagehide);
			window.removeEventListener("focus", focus);
		};
	}, [controller]);
	const resync = useCallback(() => {
		if (loadingRef.current) return;
		loadingRef.current = true;
		void controller.refresh().finally(() => { loadingRef.current = false; });
	}, [controller]);
	useServerResync(resync);
	const studyChanged = useCallback(() => {
		// Heartbeats also persist a revision. Do not turn each one into three
		// extra reads or replace the active presentation while it is in use.
		if (controller.getSnapshot().session?.status !== "active") resync();
	}, [controller, resync]);
	useServerEvent("study-changed", studyChanged);

	const remaining = current ? remainingReviewMs(current, state.observedAt, clock || state.observedAt) : budget * 60_000;
	const expired = Boolean(current && (current.budgetReached || remaining === 0));
	const locked = Boolean(state.busy || state.pending);
	const foregroundBusy = state.busy && state.busy !== "heartbeat" && !(preparing && state.busy === "next");
	const canWork = current?.status === "active" && !locked && !current.pendingRating;
	const restoreFocus = useCallback((owned: boolean, session?: ShortReviewSession | null) => {
		if (!owned || !workspace.current) return;
		const active = document.activeElement;
		const feedback = session?.current?.quiz && session.current.revealed ? answer.current : null;
		if (active === document.body || active && workspace.current.contains(active)) (feedback ?? focusTarget.current)?.focus({ preventScroll: true });
	}, []);
	const run = useCallback(async (action: Parameters<typeof controller.act>[0], fields: Parameters<typeof controller.act>[1] = {}) => {
		const owned = Boolean(workspace.current?.contains(document.activeElement));
		let response = await controller.act(action, fields);
		if ((action === "rate" || action === "resume") && canSelectCard(response) && document.visibilityState !== "hidden") {
			response = await controller.act("next");
		}
		setClock(Date.now()); restoreFocus(owned, response);
		return response;
	}, [controller, restoreFocus]);
	const retry = async () => {
		const owned = Boolean(workspace.current?.contains(document.activeElement));
		const pending = state.pending;
		let response = await controller.retry();
		if ((pending?.kind === "start" || pending?.command.action === "resume") && response?.preparingQuizzes &&
			canSelectCard(response) && document.visibilityState !== "hidden") {
			response = await controller.act("next");
		}
		restoreFocus(owned, response);
	};
	const start = useCallback(async (minutes: ShortReviewMinutes) => {
		const owned = Boolean(content.current?.contains(document.activeElement));
		const response = await controller.start(minutes);
		if (canSelectCard(response) && document.visibilityState !== "hidden") await controller.act("next");
		setClock(Date.now()); restoreFocus(owned);
	}, [controller, restoreFocus]);

	useEffect(() => {
		// Consume the launch intent once, after both reads have settled. A
		// history error must not be mistaken for an empty session list.
		if (!quickStart || initialSessionId || sheetId || consumed.current === controller ||
			state.loading || state.refreshing || locked || current || state.error || state.historyError) return;
		const existing = resumableReview(state.sessions);
		if (!existing && !state.readiness) return;
		consumed.current = controller;
		if (existing) {
			onSessionChange(existing.id);
			void controller.load(existing.id);
		} else if (state.readiness && state.readiness.duePropositions + state.readiness.newAvailable > 0 && document.visibilityState !== "hidden") {
			void start(3);
		} else {
			onSessionChange(null);
		}
	}, [quickStart, initialSessionId, sheetId, controller, state, locked, current, onSessionChange, start]);

	useEffect(() => {
		const pane = content.current;
		if ((!mobile && !isQuiz) || !pane) return;
		const target = card?.revealed && !card.needsRefresh ? answer.current : question.current;
		if (!target || state.error) { pane.scrollTop = 0; return; }
		// Move only the inner pane. Scrolling the document also shifts the
		// keyboard-aware shell in standalone Safari.
		const bounds = pane.getBoundingClientRect();
		const rect = target.getBoundingClientRect();
		if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
			// Keep the choices in view when the correction fits below them.
			const top = rect.top - bounds.top - 8;
			pane.scrollTop += isQuiz && card?.revealed && top > 0 ? Math.min(top, rect.bottom - bounds.bottom + 8) : top;
		}
	}, [mobile, isQuiz, card?.presentationId, card?.revealed, card?.needsRefresh, current?.status, state.error]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const target = event.target;
			if (target instanceof Element && target.closest("button,a,input,select,textarea,summary,[contenteditable='true'],[role='dialog']")) return;
			const value = controller.getSnapshot();
			const session = value.session;
			if (!session || session.status !== "active" || value.busy || value.pending || session.pendingRating) return;
			if (content.current && document.activeElement !== document.body && !content.current.contains(document.activeElement)) return;
			if (event.key === " " && session.current && !session.current.quiz && !session.current.revealed && !session.current.needsRefresh) {
				event.preventDefault(); void run("reveal");
			} else if (/^[1-4]$/.test(event.key) && session.current?.revealed && !session.current.needsRefresh) {
				event.preventDefault(); void run("rate", { rating: Number(event.key) as ShortReviewRating });
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [controller, run]);

	const revealButton = <Button type="button" className={`${touchButton} max-[928px]:w-full`} disabled={!canWork} onClick={() => { void run("reveal"); }}>
		{tr("Reveal answer")}<kbd className="ml-2 font-mono text-xs opacity-70 max-[928px]:hidden" aria-hidden="true">{tr("Space")}</kbd>
	</Button>;
	const ratingButtons = <div className="grid grid-cols-4 gap-3 max-[928px]:gap-1.5">
		{ratings.map(item => <Button key={item.rating} type="button" variant="outline"
			className={`${touchButton} h-auto min-h-18 flex-col gap-1 max-[928px]:min-h-11 max-[928px]:min-w-0 max-[928px]:px-1 max-[928px]:[overflow-wrap:anywhere]`}
			disabled={!canWork} onClick={() => { void run("rate", { rating: item.rating }); }} title={tr(item.hint)}>
			<span>{tr(item.label)}</span>
			<kbd className="font-mono text-xs text-muted-foreground max-[928px]:hidden" aria-hidden="true">{item.rating}</kbd>
		</Button>)}
	</div>;
	const quizRatings = <fieldset className="min-w-0">
		<legend className="mb-1 text-sm font-medium">{tr("How difficult was this question?")}</legend>
		{ratingButtons}
	</fieldset>;
	const reloadButton = <Button type="button" variant="outline" className={`${touchButton} max-[928px]:w-full`} disabled={!canWork || expired} onClick={() => { void run("next"); }}>
		<RefreshCw aria-hidden="true" />{tr("Reload card")}
	</Button>;
	const nextButton = <Button type="button" className={`${touchButton} max-[928px]:w-full`} disabled={!canWork || expired} onClick={() => { void run("next"); }}>
		<ArrowRight aria-hidden="true" />{tr("Next card")}
	</Button>;
	const paused = current?.status === "paused";
	const sessionAction = `${touchButton} max-[928px]:h-auto max-[928px]:flex-1`;
	const sessionButtons = <div className="flex flex-wrap gap-3 max-[928px]:justify-between max-[928px]:gap-1">
		{paused
			? <Button type="button" className={sessionAction} disabled={locked || Boolean(current.pendingRating)} onClick={() => { void run("resume"); }}>
				<Play aria-hidden="true" />{tr("Resume review")}
			</Button>
			: <Button type="button" variant="outline" className={sessionAction} disabled={locked} onClick={() => { void run("pause", { reason: "user" }); }}>
				<Pause aria-hidden="true" />{tr("Pause")}
			</Button>}
		<Button type="button" variant={paused ? "outline" : "ghost"} className={sessionAction} disabled={locked || Boolean(current?.pendingRating)} onClick={() => { void run("finish"); }}>
			{!paused && <Square className="size-4" aria-hidden="true" />}{tr("End session")}
		</Button>
	</div>;
	const mobileCardAction = !card ? !expired && !preparing && nextButton
		: card.needsRefresh ? reloadButton
			: card.revealed ? (isQuiz ? quizRatings : ratingButtons)
				: !isQuiz && revealButton;
	const mobileControls = current?.status === "paused" ? sessionButtons
		: current?.status === "active" ? <>
			{!current.pendingRating && mobileCardAction}
			{sessionButtons}
		</> : null;

	const owningSheet = current ? current.sheetId : sheetId;
	const sheetHref = owningSheet ? `/study/${encodeURIComponent(owningSheet)}` : "/study";
	// The history API returns all sheets. A review opened from a sheet must
	// not steer the learner back into a different selection.
	const resume = mobile && !current && !state.historyError && !state.error
		? resumableReview(sheetId ? state.sessions.filter(item => item.sheetId === sheetId) : state.sessions)
		: null;
	return <div ref={workspace} className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground" data-testid="quick-review">
		<TopBar>
			<h1 className={mobile ? "min-w-0 font-prose text-xl font-semibold leading-tight" : "min-w-0 truncate font-title text-2xl tracking-tight sm:text-3xl"}>{tr("Quick review")}</h1>
			<Link href={sheetHref} aria-label={tr(owningSheet ? "Back to the sheet" : "Practical sheets")} className={`${textLink} ml-auto shrink-0 text-muted-foreground`}><ArrowLeft className="size-4" aria-hidden="true" /><span className="hidden sm:inline">{tr(owningSheet ? "Back to the sheet" : "Practical sheets")}</span><span className="sm:hidden">{tr("Sheets")}</span></Link>
		</TopBar>
		<div ref={content} className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-6 sm:px-6 sm:pt-10 max-[928px]:py-3" aria-busy={state.loading || Boolean(foregroundBusy)}>
			<div className={`mx-auto w-full max-w-3xl font-prose text-base leading-relaxed ${mobile ? "space-y-4" : "space-y-6"}`}>
				{state.loading ? <div role="status" className="flex min-h-32 items-center gap-3"><BrailleSpinner label="Loading review" /><p>{tr("Loading your review…")}</p></div> : <>
					{state.error && <section role="alert" className="space-y-3 rounded-lg border border-border bg-card p-4">
						<p>{tr(reviewErrorMessage(state.error))}</p>
						<div className="flex flex-wrap gap-3">
							{state.pending ? <Button type="button" className={touchButton} disabled={Boolean(state.busy)} onClick={() => { void retry(); }}>{tr("Retry the same request")}</Button>
								: state.error.status === 401 ? <Link href="/auth/login?next=%2Freview" className={textLink}>{tr("Sign in again")}</Link>
									: <Button type="button" variant="outline" className={touchButton} disabled={Boolean(state.busy)} onClick={() => { void controller.refresh(); }}>{tr("Reload review")}</Button>}
						</div>
					</section>}
					{!current ? <>
						<section className={mobile ? "space-y-3" : "space-y-5"}>
							{mobile ? resume && (locked
								? <Button disabled className="min-h-12 w-full rounded-xl text-base font-semibold">{tr("Resume review")}</Button>
								: <Link href={sessionHref(resume)} prefetch={false}
								className="flex min-h-12 items-center justify-between gap-2 rounded-xl bg-primary px-4 py-2 font-semibold text-primary-foreground">
								<span>{tr("Resume review")}</span>
								<span className="shrink-0 text-sm tabular-nums">{reviewClock(resume.remainingMs)}</span>
							</Link>) : <div className="space-y-3">
								<h2 ref={focusTarget} tabIndex={-1} className="font-title text-3xl tracking-tight focus:outline-none">{tr("A few minutes to remember")}</h2>
								<p className="max-w-prose text-muted-foreground">{tr("Try to recall each answer before revealing it. Choose a short session and stop whenever you need to.")}</p>
							</div>}
							<fieldset disabled={locked} className={mobile ? "min-w-0" : "space-y-3"}>
								<legend className={mobile ? "mb-2 font-semibold" : "mb-3 text-sm font-medium"}>{tr("Time set aside")}</legend>
								<div className={mobile ? "grid grid-cols-3 gap-2" : "flex flex-wrap gap-3"}>
									{([3, 5, 10] as const).map(minutes => <label key={minutes}
										className={`flex min-h-12 cursor-pointer items-center border py-2 ${mobile ? "min-w-0 justify-center gap-1.5 rounded-xl px-1 text-sm" : "gap-3 rounded-md px-4"} ${budget === minutes ? "border-foreground bg-accent" : "border-border hover:bg-accent"}`}>
										<input type="radio" name="review-budget" value={minutes} checked={budget === minutes}
											aria-label={mobile ? tr("{minutes} minutes", { minutes }) : undefined}
											onChange={() => setBudget(minutes)} className="size-4 shrink-0 accent-foreground" />
										<span>{tr(mobile ? "{minutes} min" : "{minutes} minutes", { minutes })}</span>
									</label>)}
								</div>
							</fieldset>
							<Readiness state={state} formatNumber={value => number.format(value)} formatDate={displayDate} />
							{state.readinessError ? <div role="alert" className="space-y-2 text-sm"><p>{tr(reviewErrorMessage(state.readinessError))}</p><Button type="button" variant="outline" className={touchButton} disabled={locked} onClick={() => { void controller.refresh(); }}>{tr("Retry")}</Button></div> : null}
							<Button type="button" variant={resume ? "outline" : "default"} className={mobile ? `${touchButton} h-auto w-full rounded-xl text-base font-semibold` : touchButton} disabled={locked || !state.readiness || state.readiness.duePropositions + state.readiness.newAvailable === 0} onClick={() => { void start(budget); }}><Play className="size-4" aria-hidden="true" /><span className="grid"><span className="invisible col-start-1 row-start-1" aria-hidden="true">{tr("Start review")}</span><span className="invisible col-start-1 row-start-1" aria-hidden="true">{tr("Starting…")}</span><span className="col-start-1 row-start-1">{tr(state.busy === "start" ? "Starting…" : "Start review")}</span></span></Button>
							<p className="text-sm text-muted-foreground">{tr(sheetId
								? "Reviewing this sheet’s cards does not call an AI model."
								: "If enabled, AI prepares and checks quiz questions at the start of your review. This may use your plan quota or incur provider charges.")}</p>
							{mobile && <details className="border-t border-border">
								<summary className="min-h-11 cursor-pointer py-3 font-medium">{tr("A few minutes to remember")}</summary>
								<p className="text-sm text-muted-foreground">{tr("Try to recall each answer before revealing it. Choose a short session and stop whenever you need to.")}</p>
							</details>}
						</section>
						<SessionList state={state} formatDate={displayDate} formatNumber={value => number.format(value)} disabled={locked} onLoadMore={() => { void controller.loadMore(); }} onReload={resync} />
					</> : <>
						<section className={mobile ? "space-y-1 border-b border-border pb-3" : "space-y-4 border-b border-border pb-5"}>
							<div className="flex flex-wrap items-start justify-between gap-4">
								<div>
									{!mobile && <p className="text-sm text-muted-foreground">{tr(statusLabel(current))}</p>}
									<h2 ref={focusTarget} tabIndex={-1} className={mobile ? "text-lg font-semibold focus:outline-none" : "font-title text-3xl tracking-tight focus:outline-none"}>
										{tr(current.status === "completed" ? "Time well spent" : mobile ? statusLabel(current) : "Recall first")}
									</h2>
								</div>
								<div className={`flex items-center gap-2 tabular-nums ${mobile ? "text-base" : "rounded-md border border-border px-3 py-2 font-mono"}`} role="timer" aria-label={tr("Time remaining")} aria-live="off"><Clock3 className="size-4 text-muted-foreground" aria-hidden="true" /><span>{reviewClock(remaining)}</span></div>
							</div>
							<p className="text-sm text-muted-foreground">{tr("{count} reviewed", { count: number.format(current.counts.reviewed) })} · {tr("{count} to revisit", { count: number.format(current.counts.again + current.counts.hard) })}</p>
							{current.status === "active" && !mobile && sessionButtons}
						</section>
						{expired && current.status !== "completed" && <p role="status" className="rounded-lg border border-border bg-card p-4">{tr(current.current ? "Your time is up. Finish this card at your own pace, then end or pause the session." : "Your time is up. No new card will be selected.")}</p>}
						{current.issue && <p role="status" className="rounded-lg border border-border p-4">{tr(issueMessage(current.issue.code))}</p>}
						{current.pendingRating ? <section className="space-y-4 rounded-lg border border-border bg-card p-5"><h3 className="text-lg font-medium">{tr("Check the previous rating")}</h3><p>{tr("The saved result must be checked before another card can be rated. It will not be counted twice.")}</p><Button type="button" className={touchButton} disabled={locked} onClick={() => { void run("reconcile"); }}><RefreshCw aria-hidden="true" />{tr("Check saved result")}</Button></section> : null}
						{current.status === "completed" ? <section className="space-y-4"><p>{tr("Your accepted ratings are saved. A paused or finished session never adds a recall rating by itself.")}</p><p className="text-sm text-muted-foreground">{tr("Active review time: {duration}", { duration: reviewClock(current.elapsedActiveMs) })}</p><dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{ratings.map(item => <div key={item.rating} className="rounded-lg border border-border p-3"><dt className="text-sm text-muted-foreground">{tr(item.label)}</dt><dd className="text-xl tabular-nums">{number.format(current.counts[(["again", "hard", "good", "easy"] as const)[item.rating - 1]!])}</dd></div>)}</dl><p className="text-sm text-muted-foreground">{tr("These ratings describe your own recall, not a measured mastery score.")}</p><div className="flex flex-wrap gap-3"><Button type="button" variant="outline" className={touchButton} onClick={() => { controller.clear(); void controller.refresh(); }}>{tr("Choose another session")}</Button><Link href={sheetHref} className={textLink}>{tr("Back to learning")}</Link></div></section>
							: current.status === "paused" ? <section className="space-y-4 rounded-lg border border-border bg-card p-5"><p>{tr(pauseMessage(current))}</p>{!mobile && sessionButtons}</section>
								: preparing ? !state.error && <section data-testid="review-preparing" role="status" className="flex items-start gap-3 rounded-xl border border-border bg-card p-4">
									<span aria-hidden="true" className="mt-1.5"><BrailleSpinner label="Loading review" /></span>
									<div className="space-y-1">
										<h3 className="font-semibold">{tr("Preparing your review…")}</h3>
										{!current.sheetId && <p className="text-sm">{tr("If enabled, AI generates and checks questions for eligible cards.")}</p>}
										<p className="text-sm text-muted-foreground">{tr("The timer starts when the first card appears.")}</p>
									</div>
								</section>
								: card?.quiz && !card.needsRefresh ? <article ref={question} className="space-y-3" aria-label={tr("Review card")}>
									<ReviewQuiz key={card.presentationId} card={card} quiz={card.quiz} disabled={!canWork}
										pendingChoice={pendingChoice} onChoose={choice => { void run("reveal", { choice }); }}
										markdown={markdown} feedbackRef={answer} />
									{card.revealed && <>
										{!mobile && quizRatings}
										<p className="text-sm text-muted-foreground">{tr("Your assessment updates the existing Flashcards schedule.")}</p>
									</>}
								</article>
								: current.current ? <article ref={question} className="space-y-5" aria-label={tr("Review card")}>
									{current.current.quizUnavailable && <p role="status" className="text-sm text-muted-foreground" data-testid="review-quiz-unavailable">{tr("The quiz is unavailable for this card. You can review it as usual.")}</p>}
									{current.current.propositionName && <h3 className="break-words font-title text-2xl">{current.current.propositionName}</h3>}
									<div className="min-w-0 rounded-lg border border-border bg-card px-4 py-5 text-[1.0625rem] leading-relaxed sm:px-6">{markdown(current.current.question)}</div>
									{current.current.needsRefresh ? <div className="space-y-3"><p>{tr("Load this card again to continue. No new rating will be added.")}</p>{!mobile && reloadButton}</div>
										: current.current.revealed ? <>
											<section ref={answer} className="space-y-3 border-t border-border pt-5" aria-label={tr("Answer")}><h3 className="text-sm font-medium text-muted-foreground">{tr("Answer")}</h3><div className="min-w-0 text-[1.0625rem] leading-relaxed">{markdown(current.current.answer ?? "")}</div></section>
											<div className="space-y-3"><p>{tr("How did your recall feel?")}</p>{!mobile && ratingButtons}<p className="text-sm text-muted-foreground">{tr("Your assessment updates the existing Flashcards schedule.")}</p></div>
										</> : <div className="space-y-3"><p className="text-muted-foreground">{tr("Take a moment to recall the answer before revealing it.")}</p>{!mobile && revealButton}</div>}
								</article> : <section className="space-y-4"><p>{tr(expired ? "End this session when you are ready." : "Ready for the next card?")}</p>{!mobile && nextButton}{current.nextDue && <p className="text-sm text-muted-foreground">{tr("Next due: {date}", { date: displayDate(current.nextDue) })}</p>}</section>}
						<div className="min-h-8">{foregroundBusy && <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><BrailleSpinner label="Saving review" />{tr("Saving your place…")}</div>}</div>
					</>}
				</>}
			</div>
		</div>
		{mobile && !state.loading && mobileControls &&
			<div className="max-h-[50%] shrink-0 space-y-1 overflow-y-auto border-t border-border bg-background px-3 py-2" data-testid="review-controls">
				{mobileControls}
			</div>}
	</div>;
}

function Readiness({ state, formatNumber, formatDate }: { state: ReviewUiState; formatNumber: (value: number) => string; formatDate: (value: string) => string }) {
	const tr = useTranslate();
	if (!state.readiness) return null;
	const { duePropositions, newAvailable, nextDue } = state.readiness;
	return <div className="space-y-3 border-y border-border py-4">
		<p>{tr("{due} items due · {fresh} new available", { due: formatNumber(duePropositions), fresh: formatNumber(newAvailable) })}</p>
		{duePropositions + newAvailable === 0 && <><p>{tr("No cards are ready in this selection.")}</p>{nextDue && <p className="text-sm text-muted-foreground">{tr("Next due: {date}", { date: formatDate(nextDue) })}</p>}<div className="flex flex-wrap gap-4"><Link href="/plugins/flashcards/library" className={textLink}>{tr("Open Flashcards")}</Link><Link href="/study" className={textLink}>{tr("Practical sheets")}</Link></div></>}
	</div>;
}

function SessionList({ state, formatDate, formatNumber, disabled, onLoadMore, onReload }: { state: ReviewUiState; formatDate: (value: string) => string; formatNumber: (value: number) => string; disabled: boolean; onLoadMore: () => void; onReload: () => void }) {
	const tr = useTranslate();
	const { mobile } = useSidebar();
	if (!state.sessions.length && !state.historyError) return null;
	const entries = <>
		<ul className="divide-y divide-border">{state.sessions.map(session => <li key={session.id} className={mobile ? "space-y-2 py-3" : "flex flex-wrap items-center gap-3 py-4"}>
			<div className="min-w-0 flex-1">
				<p>{tr("{minutes}-minute review", { minutes: session.budgetMinutes })} · {tr(statusLabel(session))}</p>
				<p className="text-sm text-muted-foreground">{formatDate(session.updatedAt)} · {tr("{count} reviewed", { count: formatNumber(session.counts.reviewed) })}</p>
			</div>
			{disabled ? <Button type="button" variant="outline" className={touchButton} disabled>{tr("Open session")}</Button>
				: <Link href={sessionHref(session)} className={`${buttonVariants({ variant: "outline" })} ${touchButton}`}><Check className="size-4" aria-hidden="true" />{tr("Open session")}</Link>}
		</li>)}</ul>
		{state.historyError && <div role="alert" className="space-y-2">
			<p>{tr("Review history could not be loaded.")}</p>
			<Button type="button" variant="outline" className={touchButton} disabled={disabled || state.loadingMore} onClick={onReload}>{tr("Reload review")}</Button>
		</div>}
		{state.sessions.length < state.sessionsTotal && <Button type="button" variant="outline" className={touchButton} disabled={disabled || state.loadingMore} onClick={onLoadMore}>
			{state.loadingMore && <BrailleSpinner label="Loading review" />}{tr("Load older sessions")}
		</Button>}
	</>;
	if (mobile && !state.historyError) return <details className="border-t border-border">
		<summary className="min-h-11 cursor-pointer py-3 font-medium">{tr("Review history")}</summary>
		{entries}
	</details>;
	return <section className="space-y-3 border-t border-border pt-6"><h3 className="text-lg font-medium">{tr("Review history")}</h3>{entries}</section>;
}
