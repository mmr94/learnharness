import { createHash } from "node:crypto";
import type { ReviewLevel } from "../../core/study-review.ts";

/** Typed access to the native Flashcards backend. This adapter never owns a
 * second schedule or opens plugin files; the enabled plugin remains the writer. */
export interface FlashcardsReviewScope {
	deckIds?: string[];
	propositionIds?: string[];
	cueIds?: string[];
}

export type FlashcardsRating = 1 | 2 | 3 | 4;

/** Private input for generating a quiz. Never a client-facing review ticket. */
export interface FlashcardsQuizSource {
	notion: string;
	question: string;
	answer: string;
	contentHash: string;
	/** Earlier Flashcards versions returned no adaptive level. */
	level?: ReviewLevel;
}

export interface FlashcardsReadiness {
	concept?: string;
	/** Unique, introduced propositions ready for review now. */
	duePropositions: number;
	/** Unique new propositions admitted by the native per-deck daily limits. */
	newAvailable: number;
	/** Next future native FSRS cutoff, in UTC. Not a notification timezone. */
	nextDue: string | null;
}

export interface FlashcardsSchedule {
	state: 0 | 1 | 2 | 3;
	due: number;
	dueDay?: string;
	stability: number;
	difficulty: number;
	elapsed_days: number;
	scheduled_days: number;
	reps: number;
	lapses: number;
	learning_steps: number;
	last_review: number | null;
}

export interface FlashcardsCue {
	id: string;
	question: string;
	answer: string;
	latestRating: FlashcardsRating | null;
	lastReviewedAt?: number;
}

export interface FlashcardsProposition {
	id: string;
	origin?: "graph" | "file" | "manual";
	name: string;
	statement: string;
	cues: FlashcardsCue[];
	schedule: FlashcardsSchedule;
	firstReviewedAt: number | null;
	learningCueId: string | null;
	version: number;
	memberships: string[];
	archived: boolean;
}

export interface FlashcardsDeck {
	id: string;
	name: string;
	propositionIds: string[];
	newLimit: number;
	newToday: number;
	due: number;
	sourceId?: string;
}

export interface FlashcardsState {
	revision: number;
	decks: FlashcardsDeck[];
	propositions: FlashcardsProposition[];
	settings: {
		retention: number;
		learningSteps: number[];
		relearningSteps: number[];
		dayStart: number;
		chunkBudget: number;
		modelOverride: { provider: string; id: string } | null;
		thinkingOverride?: string;
	};
}

export interface FlashcardsReviewTicket {
	id: string;
	propositionId: string;
	cueId: string;
	question: string;
	propositionName: string;
	/** Server-side variant lookup only. Older Flashcards packages omit it. */
	contentHash?: string;
}

export interface FlashcardsNextReview {
	ticket: FlashcardsReviewTicket | null;
	remaining: number;
	/** Native epoch milliseconds, retained for compatibility with next-review. */
	nextDue?: number;
}

export interface FlashcardsRevealedReview {
	answer: string;
	intervals: Record<FlashcardsRating, number>;
}

export interface FlashcardsCreatedCard {
	state: FlashcardsState;
	propositionId: string;
	cueId: string;
}

export interface FlashcardsPluginHost {
	call(id: string, operation: string, input?: unknown): Promise<unknown>;
}

/** Native rejection codes are optional for compatibility with older packages.
 * Unknown transport/host errors are never guessed into a safe-to-retry result. */
export function classifyFlashcardsReviewError(error: unknown): "expired" | "changed" | "unavailable" | null {
	if (!error || typeof error !== "object" || !("code" in error)) return null;
	if (error.code === "FLASHCARDS_REVIEW_EXPIRED") return "expired";
	if (error.code === "FLASHCARDS_REVIEW_CHANGED") return "changed";
	if (error.code === "FLASHCARDS_REVIEW_UNAVAILABLE") return "unavailable";
	return null;
}

interface AdapterDependencies {
	getHost?: () => FlashcardsPluginHost | Promise<FlashcardsPluginHost>;
}

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function state(value: unknown): FlashcardsState {
	if (!record(value) || !count(value.revision) || !Array.isArray(value.decks) || !Array.isArray(value.propositions) || !record(value.settings)) {
		throw new Error("Flashcards returned an invalid state.");
	}
	return value as unknown as FlashcardsState;
}

function createdCard(value: unknown): FlashcardsCreatedCard {
	if (!record(value) || !text(value.propositionId) || !text(value.cueId)) throw new Error("Flashcards returned an invalid card receipt.");
	return { state: state(value.state), propositionId: value.propositionId, cueId: value.cueId };
}

/** Constructing this port performs no I/O. Every operation rechecks the native
 * host lifecycle, so disabling a plugin cannot leave a cached writable backend.
 * Deliberately do not retry mutations: callers retain their durable requestId. */
export function createFlashcardsAdapter({ getHost = async () => (await import("../plugins.ts")).getPluginHost() }: AdapterDependencies = {}) {
	const call = async (operation: string, input: unknown = {}) => {
		const request = structuredClone(input);
		const value = await (await getHost()).call("flashcards", operation, request);
		// In-process callers need the same ownership boundary as the plugin's
		// JSON transport: a consumer must not mutate a live schedule by reference.
		return structuredClone(value);
	};
	return {
		async getState(): Promise<FlashcardsState> { return state(await call("get-state")); },
		async previewQuizSources(scope: FlashcardsReviewScope = {}): Promise<FlashcardsQuizSource[]> {
			const value = await call("preview-quiz-sources", scope);
			if (!Array.isArray(value) || value.length > 3) throw new Error("Flashcards returned invalid quiz sources.");
			return Array.from(value, source => {
				if (!record(source) || !text(source.notion) || !text(source.question) || !text(source.answer)
					|| !(source.level === undefined || source.level === "reinforce" || source.level === "apply" || source.level === "challenge")
					|| source.contentHash !== createHash("sha256").update(JSON.stringify([source.question, source.answer])).digest("hex")) {
					throw new Error("Flashcards returned invalid quiz sources.");
				}
				return { notion: source.notion, question: source.question, answer: source.answer, contentHash: source.contentHash,
					...(source.level === undefined ? {} : { level: source.level }) };
			});
		},
		async readiness(scope: FlashcardsReviewScope = {}, includeConcept = false): Promise<FlashcardsReadiness> {
			const value = await call("review-readiness", includeConcept ? { ...scope, includeConcept } : scope);
			if (!record(value) || !count(value.duePropositions) || !count(value.newAvailable)
				|| !(value.nextDue === null || typeof value.nextDue === "string" && Number.isFinite(Date.parse(value.nextDue)) && new Date(value.nextDue).toISOString() === value.nextDue)) {
				throw new Error("Flashcards returned invalid review readiness.");
			}
			return { duePropositions: value.duePropositions, newAvailable: value.newAvailable, nextDue: value.nextDue,
				...(includeConcept && text(value.concept) ? { concept: value.concept } : {}) };
		},
		async createDeck(input: { name: string; requestId: string }): Promise<{ deckId: string; state: FlashcardsState }> {
			const value = await call("create-deck", input);
			if (!record(value) || !text(value.deckId)) throw new Error("Flashcards returned an invalid deck receipt.");
			return { deckId: value.deckId, state: state(value) };
		},
		async createCard(input: { deckId: string; name: string; question: string; answer: string; requestId: string }): Promise<FlashcardsCreatedCard> {
			return createdCard(await call("create-card", input));
		},
		async createCue(input: { propositionId: string; question: string; answer: string; requestId: string }): Promise<FlashcardsCreatedCard> {
			return createdCard(await call("create-cue", input));
		},
		async next(scope: FlashcardsReviewScope = {}): Promise<FlashcardsNextReview> {
			const value = await call("next-review", { ...scope, includeContentHash: true });
			if (!record(value) || !count(value.remaining) || !(value.nextDue === undefined || finite(value.nextDue))) {
				throw new Error("Flashcards returned an invalid review ticket.");
			}
			const queue = { remaining: value.remaining, ...(value.nextDue === undefined ? {} : { nextDue: value.nextDue }) };
			if (value.ticket === null) return { ...queue, ticket: null };
			if (!record(value.ticket)) throw new Error("Flashcards returned an invalid review ticket.");
			const { id, propositionId, cueId, question, propositionName, contentHash } = value.ticket;
			if (!text(id) || !text(propositionId) || !text(cueId) || !text(question) || !text(propositionName)
				|| (contentHash !== undefined && (typeof contentHash !== "string" || !/^[a-f0-9]{64}$/.test(contentHash)))) {
				throw new Error("Flashcards returned an invalid review ticket.");
			}
			return { ...queue, ticket: { id, propositionId, cueId, question, propositionName,
				...(contentHash === undefined ? {} : { contentHash }) } };
		},
		async reveal(ticketId: string): Promise<FlashcardsRevealedReview> {
			const value = await call("reveal-review", { ticketId });
			if (!record(value) || typeof value.answer !== "string" || !record(value.intervals)) {
				throw new Error("Flashcards returned an invalid revealed review.");
			}
			const intervals = value.intervals;
			if (![1, 2, 3, 4].every(rating => finite(intervals[rating]))) throw new Error("Flashcards returned an invalid revealed review.");
			return value as unknown as FlashcardsRevealedReview;
		},
		async rate(input: { ticketId: string; rating: FlashcardsRating; requestId: string; quizCorrect?: boolean }): Promise<{ ok: true }> {
			const value = await call("rate-review", input);
			if (!record(value) || value.ok !== true) throw new Error("Flashcards did not acknowledge the rating.");
			return { ok: true };
		},
	};
}

export type FlashcardsAdapter = ReturnType<typeof createFlashcardsAdapter>;
