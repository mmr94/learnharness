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

/** A 320 × height viewport with centered, plain-text labels. */
export interface ReviewDiagram {
	alt: string;
	height: number;
	lines: [number, number, number, number][];
	labels: [number, number, string][];
}

interface ReviewQuiz {
	prompt: string;
	choices: string[];
	hint: string;
	diagram?: ReviewDiagram;
	/** Zero-based. These fields are absent until the learner answers. */
	selectedIndex?: number;
	correctIndex?: number;
	explanation?: string;
}

/** Private snapshot of the shuffled choices, including the answer key. */
export interface StoredReviewQuiz extends ReviewQuiz {
	correctIndex: number;
	explanation: string;
}

export const isShortReviewChoice = (value: unknown): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 4;

const onlyKeys = (value: unknown, keys: string[]): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
const text = (value: unknown, max: number): value is string =>
	typeof value === "string" && value.length <= max && value.trim().length > 0;
const coordinate = (value: unknown, max: number) => typeof value === "number" && value >= 0 && value <= max;

function isDiagram(value: unknown): value is ReviewDiagram {
	if (!onlyKeys(value, ["alt", "height", "lines", "labels"]) || !text(value.alt, 500)) return false;
	const { height, lines, labels } = value;
	if (typeof height !== "number" || !(height >= 80 && height <= 260)
		|| !Array.isArray(lines) || lines.length > 96 || !Array.isArray(labels) || labels.length > 24) return false;
	for (const line of lines) {
		if (!Array.isArray(line) || line.length !== 4 || !coordinate(line[0], 320) || !coordinate(line[1], height)
			|| !coordinate(line[2], 320) || !coordinate(line[3], height)) return false;
	}
	for (const label of labels) {
		if (!Array.isArray(label) || label.length !== 3 || !coordinate(label[0], 320)
			|| !coordinate(label[1], height) || !text(label[2], 48)) return false;
	}
	return true;
}

export function isStoredReviewQuiz(value: unknown): value is StoredReviewQuiz {
	if (!onlyKeys(value, ["prompt", "choices", "hint", "diagram", "correctIndex", "explanation", "selectedIndex"])
		|| !text(value.prompt, 500) || !text(value.hint, 500) || !text(value.explanation, 1200)
		|| (value.diagram !== undefined && !isDiagram(value.diagram))) return false;
	const { choices, correctIndex, selectedIndex } = value;
	if (!Array.isArray(choices) || choices.length < 2 || choices.length > 4
		|| !isShortReviewChoice(correctIndex) || correctIndex >= choices.length
		|| (selectedIndex !== undefined && (!isShortReviewChoice(selectedIndex) || selectedIndex >= choices.length))) return false;
	const distinct = new Set<string>();
	for (const choice of choices) {
		if (!text(choice, 300)) return false;
		distinct.add(choice.trim().normalize("NFC"));
	}
	return distinct.size === choices.length;
}

export interface ShortReviewCurrent {
	/** Changes when a native review ticket is replaced. Never an authorization. */
	presentationId: string;
	propositionId: string;
	cueId: string;
	question: string;
	quiz?: ReviewQuiz;
	/** A targeted quiz could not be prepared or verified. The native card remains usable. */
	quizUnavailable?: true;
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
	/** While active, poll next. Preparation does not count towards the review budget. */
	preparingQuizzes?: boolean;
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
	| { action: "reveal"; choice?: number }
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
