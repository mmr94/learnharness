/** Public, framework-free contract for short reviews. Ratings are the learner's
 * own recall assessment; this module never declares a skill mastered. */
export type ShortReviewMinutes = 3 | 5 | 10;
export type ShortReviewRating = 1 | 2 | 3 | 4;
export type ShortReviewStatus = "active" | "paused" | "completed";
export type ShortReviewPauseReason = "user" | "hidden" | "idle" | "restart" | "unavailable" | "uncertain-rating";
export type ShortReviewCompletionReason = "user" | "budget" | "selection-empty";

export interface ShortReviewScope {
	deckIds?: string[];
	propositionIds?: string[];
	cueIds?: string[];
}

/** Native Flashcards IDs are opaque references, including manual:<uuid> and
 * file:<uuid>. They are never filenames or user-controlled filesystem paths. */
export const isShortReviewNativeId = (value: unknown): value is string => typeof value === "string"
	&& value.length >= 1 && value.length <= 240 && !/[\u0000-\u001f\u007f]/.test(value);

export interface ShortReviewCounts {
	reviewed: number;
	again: number;
	hard: number;
	good: number;
	easy: number;
}

export interface ShortReviewCurrent {
	/** Changes when a native review ticket is replaced. Never an authorization. */
	presentationId: string;
	propositionId: string;
	cueId: string;
	question: string;
	revealed: boolean;
	needsRefresh: boolean;
	/** These fields are absent until the learner explicitly reveals the answer. */
	propositionName?: string;
	answer?: string;
	intervals?: Record<ShortReviewRating, number>;
}

export interface ShortReviewPendingRating {
	requestId: string;
	rating: ShortReviewRating;
	submittedAt: string;
	/** Reconcile this same request before selecting or grading another card. */
	uncertain: boolean;
}

export type ShortReviewIssueCode = "flashcards-unavailable" | "rating-uncertain" | "rating-not-recorded" | "card-refresh-required";
export interface ShortReviewIssue { code: ShortReviewIssueCode }

export interface ShortReviewSummary {
	id: string;
	revision: number;
	status: ShortReviewStatus;
	budgetMinutes: ShortReviewMinutes;
	elapsedActiveMs: number;
	remainingMs: number;
	budgetReached: boolean;
	counts: ShortReviewCounts;
	createdAt: string;
	updatedAt: string;
	completedAt?: string;
	pauseReason?: ShortReviewPauseReason;
	completionReason?: ShortReviewCompletionReason;
	sheetId?: string;
}

export interface ShortReviewSession extends ShortReviewSummary {
	scope: ShortReviewScope;
	current: ShortReviewCurrent | null;
	pendingRating: ShortReviewPendingRating | null;
	issue: ShortReviewIssue | null;
	/** Active time is charged only within this server-owned activity lease. */
	leaseExpiresAt: string | null;
	nextDue: string | null;
}

export interface StartShortReviewInput {
	budgetMinutes: ShortReviewMinutes;
	requestId: string;
	scope?: ShortReviewScope;
	/** Resolved/authorized by the host route; never a filesystem path. */
	sheetId?: string;
}

interface ShortReviewCommandBase { expectedRevision: number; requestId: string }
export type ShortReviewCommand = ShortReviewCommandBase & (
	| { action: "heartbeat" }
	| { action: "pause"; reason?: "user" | "hidden" }
	| { action: "resume" }
	| { action: "next" }
	| { action: "reveal" }
	| { action: "rate"; rating: ShortReviewRating }
	| { action: "reconcile" }
	| { action: "finish" }
);

export interface ShortReviewListInput { offset?: number; limit?: number; status?: ShortReviewStatus }
export interface ShortReviewList { items: ShortReviewSummary[]; total: number; offset: number; limit: number }

export type ShortReviewErrorCode = "invalid-input" | "not-found" | "revision-conflict" | "request-conflict" | "active-session-exists" | "session-paused" | "session-completed" | "current-card-unfinished" | "reveal-required" | "pending-rating" | "card-refresh-required" | "storage-invalid";

/** Returned errors have safe application codes; provider errors are not exposed. */
export interface ShortReviewService {
	start(input: StartShortReviewInput): Promise<ShortReviewSession>;
	get(id: string): Promise<ShortReviewSession>;
	list(input?: ShortReviewListInput): Promise<ShortReviewList>;
	act(id: string, command: ShortReviewCommand): Promise<ShortReviewSession>;
}
