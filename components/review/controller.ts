import type { ShortReviewCommand, ShortReviewMinutes, ShortReviewSession, ShortReviewSummary, StartShortReviewInput } from "@/src/core";
import { isReviewNumber } from "@/src/core";
import type { ReviewReadiness, ReviewSelection, ShortReviewApi } from "./api";

type ReviewAction = ShortReviewCommand["action"];
type PendingRequest = { kind: "start"; input: StartShortReviewInput } | { kind: "act"; id: string; command: ShortReviewCommand };

export interface ReviewUiError { code: string; status?: number; uncertain: boolean; operation: "read" | "mutation" }
export interface ReviewUiState {
	loading: boolean;
	refreshing: boolean;
	loadingMore: boolean;
	readiness: ReviewReadiness | null;
	readinessError: ReviewUiError | null;
	sessions: ShortReviewSummary[];
	sessionsTotal: number;
	historyError: ReviewUiError | null;
	session: ShortReviewSession | null;
	observedAt: number;
	busy: ReviewAction | "start" | null;
	pending: PendingRequest | null;
	error: ReviewUiError | null;
}

const initialState = (): ReviewUiState => ({ loading: true, refreshing: false, loadingMore: false, readiness: null, readinessError: null, sessions: [], sessionsTotal: 0, historyError: null, session: null, observedAt: 0, busy: null, pending: null, error: null });

function reviewError(error: unknown, operation: "read" | "mutation" = "mutation"): ReviewUiError {
	const source = error && typeof error === "object" ? error as { code?: unknown; status?: unknown; uncertain?: unknown } : {};
	const status = typeof source.status === "number" ? source.status : undefined;
	const code = typeof source.code === "string" ? source.code : "network-unavailable";
	return { code, status, operation, uncertain: source.uncertain === true || status === undefined || status === 0 || status === 408 || status >= 500 };
}

/** Render only application copy. Provider or transport exception text may
 * contain private context and is never copied into this screen. */
export function reviewErrorMessage(error: ReviewUiError): string {
	if (error.status === 401 || error.code === "auth_required") return "Your session has expired. Sign in again.";
	if (["sheet-cards-unavailable", "sheet_cards_unavailable", "sheet-cards-missing", "not_ready"].includes(error.code)) return "Cards for this sheet are not ready. Open the sheet to import or restore them.";
	if (["revision-conflict", "revision_conflict", "conflict"].includes(error.code)) return "This session changed elsewhere. Reload it before continuing.";
	if (error.code === "active-session-exists") return "Another short review is already running. Resume it or pause it first.";
	if (error.code === "not-found" || error.code === "not_found") return "This review session is no longer available.";
	if (error.code === "session-paused") return "This session is paused. Resume it before continuing.";
	if (error.code === "session-completed") return "This session has ended. Start another when you are ready.";
	if (error.code === "pending-rating") return "A previous rating still needs to be checked. Check its result before continuing.";
	if (error.code === "card-refresh-required") return "This card needs to be loaded again. No rating was added.";
	if (error.code === "reveal-required") return "Reveal the answer before assessing your recall.";
	if (error.code === "current-card-unfinished") return "Finish this card or pause the session before moving on.";
	if (error.status === 429) return "Too many requests. Wait a moment, then try again.";
	if (error.operation === "read") return "Could not load the review. Retry when connected.";
	return error.uncertain ? "The response was lost. Retry the same request to check what was saved." : "The review could not be updated. Reload it and try again.";
}

/** A client command is reserved synchronously, before the first await. If its
 * response is uncertain, Retry reuses the complete command and request ID.
 * Native receipts, never client counters, decide whether a rating was saved. */
export function createShortReviewController({ api, selection = {}, now = Date.now, requestId = () => crypto.randomUUID(), onSessionChange }: {
	api: ShortReviewApi;
	selection?: ReviewSelection;
	now?: () => number;
	requestId?: () => string;
	onSessionChange?: (id: string | null) => void;
}) {
	let state = initialState();
	const listeners = new Set<() => void>();
	let readVersion = 0;
	let reads: AbortController | null = null;
	let hiddenPauseWanted = false;
	let navigationEnabled = true;
	const update = (patch: Partial<ReviewUiState>) => {
		state = { ...state, ...patch };
		for (const listener of listeners) listener();
	};
	const applySession = (session: ShortReviewSession) => {
		const summaries = [session, ...state.sessions.filter(item => item.id !== session.id)].slice(0, 10);
		update({ session, observedAt: now(), sessions: summaries, sessionsTotal: Math.max(state.sessionsTotal, summaries.length) });
	};

	async function submit(pending: PendingRequest, keepalive = false): Promise<ShortReviewSession | null> {
		if (state.busy) return null;
		readVersion++; reads?.abort(); reads = null;
		update({ loading: false, refreshing: false, loadingMore: false, busy: pending.kind === "start" ? "start" : pending.command.action, pending, error: null });
		try {
			const session = pending.kind === "start" ? await api.start(pending.input, { keepalive }) : await api.act(pending.id, pending.command, { keepalive });
			applySession(session);
			if (pending.kind === "start" && navigationEnabled) {
				try { onSessionChange?.(session.id); } catch { /* A location failure does not make an accepted server command uncertain. */ }
			}
			update({ busy: null, pending: null, error: null });
			if (hiddenPauseWanted && session.status === "active") {
				hiddenPauseWanted = false;
				return act("pause", { reason: "hidden" }, true);
			}
			hiddenPauseWanted = false;
			return session;
		} catch (cause) {
			const error = reviewError(cause);
			update({ busy: null, pending: error.uncertain ? pending : null, error,
				...(error.status === 401 ? { session: null, sessions: [], readiness: null } : {}) });
			return null;
		}
	}

	async function load(sessionId?: string | null, background = false) {
		if (state.busy || state.pending) return;
		const version = ++readVersion;
		reads?.abort();
		const controller = new AbortController(); reads = controller;
		update(background ? { refreshing: true } : { loading: true, error: null });
		const [readiness, sessions, session] = await Promise.allSettled([
			api.readiness(selection, { signal: controller.signal }),
			api.list({ signal: controller.signal }),
			sessionId ? api.get(sessionId, { signal: controller.signal }) : Promise.resolve(null),
		]);
		if (version !== readVersion || controller.signal.aborted) return;
		const patch: Partial<ReviewUiState> = { loading: false, refreshing: false, loadingMore: false };
		if (readiness.status === "fulfilled") { patch.readiness = readiness.value; patch.readinessError = null; }
		else { patch.readiness = null; patch.readinessError = reviewError(readiness.reason, "read"); }
		if (sessions.status === "fulfilled") { patch.sessions = sessions.value.items; patch.sessionsTotal = sessions.value.total; patch.historyError = null; }
		else patch.historyError = reviewError(sessions.reason, "read");
		if (session.status === "fulfilled") { if (session.value) { patch.session = session.value; patch.observedAt = now(); patch.error = null; } else if (!background) patch.session = null; }
		else { patch.error = reviewError(session.reason, "read"); if (!background) patch.session = null; }
		const authError = [patch.error, patch.historyError, patch.readinessError].find(error => error?.status === 401);
		if (authError) { patch.error = authError; patch.session = null; patch.sessions = []; patch.readiness = null; }
		update(patch);
	}

	async function loadMore() {
		if (state.busy || state.pending || state.loadingMore || state.sessions.length >= state.sessionsTotal) return;
		const version = ++readVersion;
		reads?.abort(); const controller = new AbortController(); reads = controller;
		update({ refreshing: false, loadingMore: true, historyError: null });
		try {
			const page = await api.list({ offset: state.sessions.length, limit: 10, signal: controller.signal });
			if (version !== readVersion || controller.signal.aborted) return;
			const previous = new Set(state.sessions.map(item => item.id));
			update({ sessions: [...state.sessions, ...page.items.filter(item => !previous.has(item.id))], sessionsTotal: page.total, loadingMore: false });
		} catch (cause) {
			if (version === readVersion && !controller.signal.aborted) {
				const error = reviewError(cause, "read");
				update({ loadingMore: false, historyError: error, ...(error.status === 401 ? { error, session: null, sessions: [], readiness: null } : {}) });
			}
		}
	}

	async function act(action: ReviewAction, fields: { rating?: 1 | 2 | 3 | 4; reason?: "user" | "hidden"; choice?: number; value?: string } = {}, keepalive = false) {
		if (state.busy || state.pending || !state.session) return null;
		if (action === "reveal") {
			const card = state.session.current;
			if (!card || card.revealed || card.needsRefresh || state.session.status !== "active" || state.session.pendingRating) return null;
			const { choice, value } = fields;
			if (card.quiz?.kind === "numeric") {
				if (choice !== undefined || !isReviewNumber(value)) return null;
			} else if (card.quiz && card.quiz.kind !== "explain") {
				if (value !== undefined || choice === undefined || !Number.isInteger(choice) || choice < 0 || choice >= card.quiz.choices.length) return null;
			} else if (choice !== undefined || value !== undefined) return null;
		}
		const base = { expectedRevision: state.session.revision, requestId: requestId() };
		const command: ShortReviewCommand = action === "rate" ? { ...base, action, rating: fields.rating! }
			: action === "pause" ? { ...base, action, reason: fields.reason }
				: action === "reveal" && fields.choice !== undefined ? { ...base, action, choice: fields.choice }
					: action === "reveal" && fields.value !== undefined ? { ...base, action, value: fields.value }
						: { ...base, action };
		return submit({ kind: "act", id: state.session.id, command }, keepalive);
	}

	return {
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		getSnapshot: () => state,
		activate() { navigationEnabled = true; },
		deactivate() { navigationEnabled = false; readVersion++; reads?.abort(); reads = null; },
		load,
		loadMore,
		refresh() { return load(state.session?.id, true); },
		start(budgetMinutes: ShortReviewMinutes) {
			if (state.busy || state.pending) return Promise.resolve(null);
			return submit({ kind: "start", input: { budgetMinutes, requestId: requestId(), ...selection } });
		},
		act,
		retry() { return state.pending && !state.busy ? submit(state.pending) : Promise.resolve(null); },
		requestHiddenPause() {
			// A user may leave while the server is reserving a new session.
			if (state.busy === "start") { hiddenPauseWanted = true; return; }
			if (state.session?.status !== "active") return;
			hiddenPauseWanted = true;
			if (!state.busy && !state.pending) { hiddenPauseWanted = false; void act("pause", { reason: "hidden" }, true); }
		},
		cancelReads() { readVersion++; reads?.abort(); reads = null; },
		clear() {
			if (state.busy || state.pending || state.session?.status === "active") return;
			update({ session: null, error: null }); if (navigationEnabled) onSessionChange?.(null);
		},
	};
}

export type ShortReviewController = ReturnType<typeof createShortReviewController>;

/** The server bounds active time with a lease. The display interpolates only
 * within that same lease; it never derives or submits a recall rating. */
export function remainingReviewMs(session: ShortReviewSession, observedAt: number, now: number): number {
	if (session.status !== "active" || session.preparingQuizzes || !session.leaseExpiresAt) return Math.max(0, session.remainingMs);
	const lease = Date.parse(session.leaseExpiresAt);
	const elapsed = Math.max(0, Math.min(now - observedAt, Number.isFinite(lease) ? lease - observedAt : 0));
	return Math.max(0, session.remainingMs - elapsed);
}

export function reviewClock(ms: number): string {
	const seconds = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
