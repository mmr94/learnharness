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

export type ReviewLevel = "reinforce" | "apply" | "challenge";

interface ReviewQuizBase {
	prompt: string;
	choices: string[];
	hint: string;
	diagram?: ReviewDiagram;
	level?: ReviewLevel;
	explanation?: string;
}

interface ChoiceQuiz extends ReviewQuizBase {
	/** Legacy sessions and hand-authored quizzes have no discriminator. */
	kind?: "choice";
	selectedIndex?: number;
	correctIndex?: number;
	unit?: never;
	correctValue?: never;
	enteredValue?: never;
	isCorrect?: never;
	solution?: never;
}

interface NumericQuiz extends ReviewQuizBase {
	kind: "numeric";
	unit: string;
	correctValue?: string;
	enteredValue?: string;
	isCorrect?: boolean;
	selectedIndex?: never;
	correctIndex?: never;
	solution?: never;
}

interface ExplanationQuiz extends ReviewQuizBase {
	kind: "explain";
	solution?: string;
	selectedIndex?: never;
	correctIndex?: never;
	unit?: never;
	correctValue?: never;
	enteredValue?: never;
	isCorrect?: never;
}

/** Public answers, solutions and explanations are absent until reveal. */
export type ReviewQuiz = ChoiceQuiz | NumericQuiz | ExplanationQuiz;

/** Private snapshot with the answer key. Numeric correctness is derived at reveal. */
export type StoredReviewQuiz = { explanation: string } & (
	| (ChoiceQuiz & { correctIndex: number })
	| (NumericQuiz & { correctValue: string; isCorrect?: never })
	| (ExplanationQuiz & { solution: string })
);

export const isReviewNumber = (value: unknown): value is string =>
	typeof value === "string" && value.length <= 32 && /^[+−-]?(?:\d+|\d*[.,]\d+)$/u.test(value);

/** Compare decimal strings exactly, even beyond IEEE 754 precision. */
function canonicalDecimal(value: string) {
	const [whole, fraction = ""] = value.replace(/^[+−-]/u, "").split(/[.,]/u);
	const integer = whole!.replace(/^0+/, "") || "0";
	const digits = fraction.replace(/0+$/, "");
	const negative = /^[−-]/u.test(value) && (integer !== "0" || digits !== "");
	return (negative ? "-" : "") + integer + "." + digits;
}

export function sameReviewNumber(a: string, b: string): boolean {
	return isReviewNumber(a) && isReviewNumber(b) && canonicalDecimal(a) === canonicalDecimal(b);
}

/** An explanation is self-assessed. Only submitted choices or values have a score. */
export function reviewQuizCorrect(quiz: StoredReviewQuiz | undefined): boolean | undefined {
	if (!quiz || quiz.kind === "explain") return;
	if (quiz.kind === "numeric") {
		if (quiz.enteredValue === undefined) return;
		return sameReviewNumber(quiz.enteredValue, quiz.correctValue);
	}
	if (quiz.selectedIndex === undefined) return;
	return quiz.selectedIndex === quiz.correctIndex;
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
	if (typeof value !== "object" || value === null) return false;
	const kind = "kind" in value ? value.kind : undefined;
	const fields = kind === "numeric" ? ["unit", "correctValue", "enteredValue"]
		: kind === "explain" ? ["solution"] : ["correctIndex", "selectedIndex"];
	if (!onlyKeys(value, ["kind", "level", "prompt", "choices", "hint", "diagram", "explanation", ...fields])
		|| !text(value.prompt, 500) || !text(value.hint, 500) || !text(value.explanation, 1200)
		|| (value.level !== undefined && value.level !== "reinforce" && value.level !== "apply" && value.level !== "challenge")
		|| !Array.isArray(value.choices)
		|| (value.diagram !== undefined && !isDiagram(value.diagram))) return false;
	if (kind === "numeric") {
		return value.choices.length === 0 && isReviewNumber(value.correctValue)
			&& (value.enteredValue === undefined || isReviewNumber(value.enteredValue))
			&& typeof value.unit === "string" && value.unit.length <= 24 && value.unit === value.unit.trim()
			&& !/[\p{C}\p{Zl}\p{Zp}<>`]/u.test(value.unit);
	}
	if (kind === "explain") return value.choices.length === 0 && text(value.solution, 1200);
	if (kind !== undefined && kind !== "choice") return false;
	const { choices, correctIndex, selectedIndex } = value;
	if (choices.length < 2 || choices.length > 4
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
	| { action: "reveal"; choice?: number; value?: string }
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
