import { createHash, randomUUID } from "node:crypto";
import { isReviewNumber, isShortReviewChoice, isShortReviewNativeId, reviewQuizCorrect } from "../../core/study-review.ts";
import type {
	ReviewQuiz, ShortReviewCommand, ShortReviewCompletionReason, ShortReviewErrorCode, ShortReviewList,
	ShortReviewListInput, ShortReviewService, ShortReviewSession, ShortReviewScope,
	ShortReviewSummary, StartShortReviewInput, StoredReviewQuiz,
} from "../../core/study-review.ts";
import {
	createShortReviewStore, isShortReviewId, isShortReviewRequestId,
	MAX_SHORT_REVIEW_RECEIPTS, type StoredShortReview,
} from "../../store/study-review.ts";
import { classifyFlashcardsReviewError, type FlashcardsAdapter } from "./flashcards.ts";
import { loadReviewQuiz, shuffleReviewQuiz } from "./review-quiz.ts";

/** Heartbeat every five seconds while visible. A closed/unreachable browser can
 * consume at most this remaining lease, never the whole time spent away. */
export const SHORT_REVIEW_ACTIVITY_LEASE_MS = 15_000;

const PREPARATION_TIMEOUT_MS = 150_000;
interface ProcessState { runtimeId: string; queues: Map<string, Promise<unknown>>; preparations?: Map<string, AbortController> }
const key = Symbol.for("learnharness.short-review-runtime.v1");
const globals = globalThis as unknown as Record<symbol, ProcessState | undefined>;
const processState: ProcessState = globals[key] ??= { runtimeId: randomUUID(), queues: new Map() };
const preparations = processState.preparations ??= new Map<string, AbortController>();

export class ShortReviewError extends Error {
	constructor(readonly code: ShortReviewErrorCode, message: string, readonly status = 400) { super(message); this.name = "ShortReviewError"; }
}

interface ShortReviewDependencies {
	directory: string;
	flashcards: Pick<FlashcardsAdapter, "next" | "reveal" | "rate">;
	prepareQuizzes?: (scope: ShortReviewScope, signal: AbortSignal) => Promise<Record<string, StoredReviewQuiz | null> | undefined>;
	now?: () => number;
	id?: () => string;
	/** Test seam simulating a fresh server process without resetting modules. */
	runtimeId?: string;
	/** Native operations are local, but an unavailable/uncooperative host must
	 * not hold the profile command queue forever. No timed-out grade is retried. */
	operationTimeoutMs?: number;
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const inputError = () => new ShortReviewError("invalid-input", "Invalid short review request.");

function scopeOf(value: unknown): ShortReviewScope {
	if (value === undefined) return {};
	if (!object(value) || Object.keys(value).some(key => !["deckIds", "propositionIds", "cueIds"].includes(key))) throw inputError();
	const result: ShortReviewScope = {};
	for (const key of ["deckIds", "propositionIds", "cueIds"] as const) {
		const entries = value[key];
		if (entries === undefined) continue;
		if (!Array.isArray(entries) || entries.length > 1000 || !entries.every(isShortReviewNativeId)) throw inputError();
		result[key] = [...new Set(entries)].sort();
	}
	return result;
}

function startOf(input: StartShortReviewInput) {
	if (!object(input) || Object.keys(input).some(key => !["budgetMinutes", "requestId", "scope", "sheetId"].includes(key))
		|| ![3, 5, 10].includes(input.budgetMinutes) || !isShortReviewRequestId(input.requestId)
		|| input.sheetId !== undefined && !isShortReviewId(input.sheetId)) throw inputError();
	return { budgetMinutes: input.budgetMinutes, requestId: input.requestId, scope: scopeOf(input.scope), ...(input.sheetId === undefined ? {} : { sheetId: input.sheetId }) };
}

function commandOf(input: ShortReviewCommand): ShortReviewCommand {
	if (!object(input) || !isShortReviewRequestId(input.requestId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0
		|| !["heartbeat", "pause", "resume", "next", "reveal", "rate", "reconcile", "finish"].includes(input.action)) throw inputError();
	const allowed = ["action", "expectedRevision", "requestId"];
	if (input.action === "pause") allowed.push("reason");
	if (input.action === "rate") allowed.push("rating");
	if (input.action === "reveal") allowed.push("choice", "value");
	if (Object.keys(input).some(key => !allowed.includes(key))) throw inputError();
	if (input.action === "reveal" && input.choice !== undefined && !isShortReviewChoice(input.choice)) throw inputError();
	if (input.action === "reveal" && input.value !== undefined && (input.choice !== undefined || !isReviewNumber(input.value))) throw inputError();
	if (input.action === "rate" && ![1, 2, 3, 4].includes(input.rating)) throw inputError();
	if (input.action === "pause" && input.reason !== undefined && !["user", "hidden"].includes(input.reason)) throw inputError();
	return structuredClone(input);
}

function commandFingerprint(command: ShortReviewCommand) {
	return digest({ action: command.action, expectedRevision: command.expectedRevision,
		...(command.action === "reveal" && command.choice !== undefined ? { choice: command.choice } : {}),
		...(command.action === "reveal" && command.value !== undefined ? { value: command.value } : {}),
		...(command.action === "rate" ? { rating: command.rating } : {}),
		...(command.action === "pause" ? { reason: command.reason ?? "user" } : {}) });
}

function charge(record: StoredShortReview, now: number, renew: boolean) {
	if (record.status !== "active" || record.lastTickAt === null || record.leaseExpiresAt === null) return;
	const until = Math.max(record.lastTickAt, Math.min(now, record.leaseExpiresAt));
	if (!record.preparingQuizzes) record.elapsedActiveMs += until - record.lastTickAt;
	record.lastTickAt = until;
	if (now >= record.leaseExpiresAt) {
		record.status = "paused"; record.pauseReason = "idle";
		record.lastTickAt = null; record.leaseExpiresAt = null;
	} else if (renew) record.leaseExpiresAt = Math.max(now, until) + SHORT_REVIEW_ACTIVITY_LEASE_MS;
}

function pause(record: StoredShortReview, reason: NonNullable<StoredShortReview["pauseReason"]>) {
	if (record.status === "completed") return;
	record.status = "paused"; record.pauseReason = reason;
	record.lastTickAt = null; record.leaseExpiresAt = null;
}

function complete(record: StoredShortReview, reason: ShortReviewCompletionReason, now: number) {
	record.status = "completed"; record.completionReason = reason; record.completedAt = new Date(now).toISOString();
	delete record.pauseReason;
	delete record.preparingQuizzes;
	delete record.preparedQuizzes;
	record.current = null; record.lastTickAt = null; record.leaseExpiresAt = null; record.issue = null;
}

function summary(record: StoredShortReview): ShortReviewSummary {
	const budget = record.budgetMinutes * 60_000;
	return {
		id: record.id, revision: record.revision, status: record.status, budgetMinutes: record.budgetMinutes,
		elapsedActiveMs: record.elapsedActiveMs, remainingMs: Math.max(0, budget - record.elapsedActiveMs), budgetReached: record.elapsedActiveMs >= budget,
		counts: structuredClone(record.counts), createdAt: record.createdAt, updatedAt: record.updatedAt,
		...(record.completedAt ? { completedAt: record.completedAt } : {}), ...(record.pauseReason ? { pauseReason: record.pauseReason } : {}),
		...(record.completionReason ? { completionReason: record.completionReason } : {}), ...(record.sheetId ? { sheetId: record.sheetId } : {}),
	};
}

/** Only explicitly public fields cross the response boundary before reveal. */
function quizView(quiz: StoredReviewQuiz, revealed: boolean): ReviewQuiz {
	const prompt = {
		prompt: quiz.prompt, hint: quiz.hint,
		...(quiz.diagram ? { diagram: quiz.diagram } : {}),
		...(quiz.level ? { level: quiz.level } : {}),
	};
	if (quiz.kind === "numeric") return {
		...prompt, kind: quiz.kind, choices: [], unit: quiz.unit,
		...(revealed ? { enteredValue: quiz.enteredValue!, correctValue: quiz.correctValue,
			isCorrect: reviewQuizCorrect(quiz)!, explanation: quiz.explanation } : {}),
	};
	if (quiz.kind === "explain") return {
		...prompt, kind: quiz.kind, choices: [],
		...(revealed ? { solution: quiz.solution, explanation: quiz.explanation } : {}),
	};
	return {
		...prompt, ...(quiz.kind ? { kind: quiz.kind } : {}), choices: quiz.choices,
		...(revealed ? { selectedIndex: quiz.selectedIndex!, correctIndex: quiz.correctIndex, explanation: quiz.explanation } : {}),
	};
}

function view(record: StoredShortReview, now: number): ShortReviewSession {
	const effective = structuredClone(record);
	charge(effective, now, false);
	const current = effective.current;
	const quiz = current?.quiz;
	return {
		...summary(effective), scope: effective.scope,
		...(effective.preparingQuizzes ? { preparingQuizzes: true } : {}),
		current: current ? {
			presentationId: current.presentationId, propositionId: current.propositionId, cueId: current.cueId,
			question: quiz && !current.revealed ? quiz.prompt : current.question, revealed: current.revealed, needsRefresh: current.needsRefresh,
			...(current.quizUnavailable ? { quizUnavailable: true } : {}),
			...(quiz ? { quiz: quizView(quiz, current.revealed) } : {}),
			...(current.revealed ? { propositionName: current.propositionName, answer: current.answer!, intervals: current.intervals! } : {}),
		} : null,
		pendingRating: effective.pendingRating ? { requestId: effective.pendingRating.requestId, rating: effective.pendingRating.rating,
			submittedAt: effective.pendingRating.submittedAt, uncertain: effective.pendingRating.uncertain } : null,
		issue: effective.issue, nextDue: effective.nextDue,
		leaseExpiresAt: effective.leaseExpiresAt === null ? null : new Date(effective.leaseExpiresAt).toISOString(),
	};
}

/** The host creates one port per profile. State mutations serialize by resolved
 * directory even when route chunks create separate service handles. The only
 * scheduler/grade writer remains the native Flashcards adapter. */
export function createShortReviewService({ directory, flashcards, prepareQuizzes, now = Date.now, id = randomUUID, runtimeId = processState.runtimeId, operationTimeoutMs = 10_000 }: ShortReviewDependencies): ShortReviewService {
	if (!isShortReviewId(runtimeId) || !Number.isSafeInteger(operationTimeoutMs) || operationTimeoutMs < 1 || operationTimeoutMs > 30_000) throw inputError();
	const store = createShortReviewStore(directory);
	const time = () => { const value = now(); if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) throw inputError(); return value; };
	const bounded = async <T>(operation: () => Promise<T>): Promise<T> => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([Promise.resolve().then(operation), new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error("Flashcards operation exceeded its deadline.")), operationTimeoutMs);
			})]);
		} finally { clearTimeout(timer); }
	};
	const serial = <T>(run: () => Promise<T> | T): Promise<T> => {
		const previous = processState.queues.get(store.root) ?? Promise.resolve();
		const work = previous.catch(() => {}).then(run);
		processState.queues.set(store.root, work);
		void work.finally(() => { if (processState.queues.get(store.root) === work) processState.queues.delete(store.root); }).catch(() => {});
		return work;
	};
	const read = (sessionId: string): StoredShortReview => {
		if (!isShortReviewId(sessionId)) throw inputError();
		let record: StoredShortReview | null;
		try { record = store.get(sessionId); } catch { throw new ShortReviewError("storage-invalid", "The saved review could not be read safely.", 503); }
		if (!record) throw new ShortReviewError("not-found", "Short review not found.", 404);
		return recover(record);
	};
	const save = (record: StoredShortReview) => {
		try { store.save(record); } catch { throw new ShortReviewError("storage-invalid", "The review could not be saved safely.", 503); }
	};
	const preparationKey = (sessionId: string) => `${store.root}\0${sessionId}`;
	// Only the initial durable start admits a model call. Run it outside the
	// profile queue, then atomically save the private result without changing
	// the public revision. A queued next is the only way to present a card.
	const prepare = async (sessionId: string, scope: ShortReviewScope) => {
		if (!prepareQuizzes) return;
		const key = preparationKey(sessionId);
		const controller = new AbortController();
		preparations.set(key, controller);
		const timer = setTimeout(() => controller.abort(), PREPARATION_TIMEOUT_MS);
		timer.unref();
		const cleanup = () => {
			clearTimeout(timer);
			if (preparations.get(key) === controller) preparations.delete(key);
		};
		controller.signal.addEventListener("abort", cleanup, { once: true });
		try {
			const batch = await prepareQuizzes(structuredClone(scope), controller.signal);
			if (controller.signal.aborted) return;
			await serial(() => {
				if (controller.signal.aborted) return;
				const record = store.get(sessionId);
				if (!record?.preparingQuizzes || record.runtimeId !== runtimeId) return;
				record.preparedQuizzes = batch;
				save(record);
				cleanup();
			});
		} catch {
			// A rejected, malformed or interrupted batch leaves the initial
			// empty map intact. Never retry a model call on the learner's behalf.
		} finally { cleanup(); }
	};
	const variant = (record: StoredShortReview, hash: string | undefined) => {
		const batch = record.preparedQuizzes;
		if (batch) {
			if (!Object.keys(batch).length) return { quizUnavailable: true as const };
			if (hash && Object.hasOwn(batch, hash)) {
				const quiz = batch[hash];
				if (quiz === "used") return {};
				if (!quiz) return { quizUnavailable: true as const };
				batch[hash] = "used";
				return { quiz: shuffleReviewQuiz(quiz) };
			}
		}
		const quiz = loadReviewQuiz(directory, hash);
		return quiz ? { quiz } : {};
	};
	const recover = (record: StoredShortReview) => {
		if (record.status !== "completed" && record.runtimeId !== runtimeId) {
			// Do not charge time after a crash, replay a grade, or create a ticket.
			pause(record, "restart");
			if (record.preparingQuizzes) preparations.get(preparationKey(record.id))?.abort();
			if (record.current) record.current.needsRefresh = true;
			if (record.pendingRating) { record.pendingRating.uncertain = true; record.issue = { code: "rating-uncertain" }; }
			record.runtimeId = runtimeId; record.updatedAt = new Date(time()).toISOString(); record.revision++;
			save(record);
		}
		return record;
	};
	const all = () => {
		try { return store.list().map(recover); }
		catch (error) { if (error instanceof ShortReviewError) throw error; throw new ShortReviewError("storage-invalid", "Saved reviews could not be read safely.", 503); }
	};
	const assertNoOtherActive = (except: string, at: number) => {
		for (const record of all()) {
			if (record.id === except) continue;
			const wasActive = record.status === "active";
			charge(record, at, false);
			if (wasActive && record.status === "paused") { record.revision++; record.updatedAt = new Date(at).toISOString(); save(record); }
			if (record.status === "active") throw new ShortReviewError("active-session-exists", "Pause the active review before starting another.", 409);
		}
	};
	const appendReceipt = (record: StoredShortReview, requestId: string, fingerprint: string) => {
		const old = record.receipts.find(receipt => receipt.requestId === requestId);
		if (old) { if (old.fingerprint !== fingerprint) throw new ShortReviewError("request-conflict", "This request identity belongs to different work.", 409); return; }
		// Heartbeat receipts are recoverable synchronization, not grade receipts.
		// Retain a large bounded window; native grade receipts remain persistent.
		if (record.receipts.length >= MAX_SHORT_REVIEW_RECEIPTS) record.receipts.shift();
		record.receipts.push({ requestId, fingerprint });
	};
	const commit = (record: StoredShortReview, requestId: string, fingerprint: string) => {
		appendReceipt(record, requestId, fingerprint);
		record.updatedAt = new Date(time()).toISOString(); record.revision++;
		save(record);
		return view(record, time());
	};
	const requireActive = (record: StoredShortReview) => {
		if (record.status === "completed") throw new ShortReviewError("session-completed", "This review is complete.", 409);
		if (record.status !== "active") throw new ShortReviewError("session-paused", "Resume the review before continuing.", 409);
	};
	const requireNoRating = (record: StoredShortReview) => {
		if (record.pendingRating) throw new ShortReviewError("pending-rating", "Reconcile the pending rating before continuing.", 409);
	};
	const settleRating = async (record: StoredShortReview) => {
		const pending = record.pendingRating;
		if (!pending) return;
		try {
			await bounded(() => flashcards.rate({
				ticketId: pending.ticketId, rating: pending.rating, requestId: pending.requestId,
				...(pending.quizCorrect !== undefined ? { quizCorrect: pending.quizCorrect } : {}),
			}));
			record.counts.reviewed++;
			record.counts[(["again", "hard", "good", "easy"] as const)[pending.rating - 1]!]++;
			record.current = null; record.pendingRating = null; record.issue = null;
			appendReceipt(record, pending.requestId, pending.fingerprint);
		} catch (error) {
			if (classifyFlashcardsReviewError(error)) {
				// Receipt lookup precedes ticket validation in native rate-review.
				// A native expired/changed/unavailable code therefore proves this
				// exact rating was not recorded in the current plugin store.
				record.pendingRating = null;
				if (record.current) record.current.needsRefresh = true;
				record.issue = { code: "rating-not-recorded" };
				appendReceipt(record, pending.requestId, pending.fingerprint);
			} else {
				pending.uncertain = true; record.issue = { code: "rating-uncertain" };
				pause(record, "uncertain-rating");
			}
		}
	};
	return {
		start(input) {
			return serial(() => {
				const checked = startOf(input), at = time();
				const sessionId = `review_${digest(checked.requestId).slice(0, 32)}`;
				const fingerprint = digest({ budgetMinutes: checked.budgetMinutes, scope: checked.scope, sheetId: checked.sheetId ?? null });
				let existing: StoredShortReview | null;
				try { existing = store.get(sessionId); } catch { throw new ShortReviewError("storage-invalid", "The saved review could not be read safely.", 503); }
				if (existing) {
					if (existing.startRequestId !== checked.requestId || existing.startFingerprint !== fingerprint) throw new ShortReviewError("request-conflict", "This request identity belongs to a different review.", 409);
					return view(recover(existing), at);
				}
				assertNoOtherActive(sessionId, at);
				const record: StoredShortReview = {
					schemaVersion: 1, id: sessionId, startRequestId: checked.requestId, startFingerprint: fingerprint,
					runtimeId, revision: 1, status: "active", budgetMinutes: checked.budgetMinutes,
					elapsedActiveMs: 0, lastTickAt: at, leaseExpiresAt: at + SHORT_REVIEW_ACTIVITY_LEASE_MS,
					counts: { reviewed: 0, again: 0, hard: 0, good: 0, easy: 0 },
					createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(), scope: checked.scope,
					...(prepareQuizzes ? { preparingQuizzes: true, preparedQuizzes: {} } : {}),
					...(checked.sheetId ? { sheetId: checked.sheetId } : {}), current: null, pendingRating: null,
					issue: null, nextDue: null, receipts: [],
				};
				save(record);
				if (prepareQuizzes) void prepare(record.id, record.scope);
				return view(record, at);
			});
		},
		get(sessionId) { return serial(() => view(read(sessionId), time())); },
		list(input: ShortReviewListInput = {}): Promise<ShortReviewList> {
			return serial(() => {
				const { offset = 0, limit = 20, status } = input;
				if (!object(input) || Object.keys(input).some(key => !["offset", "limit", "status"].includes(key)) || !Number.isSafeInteger(offset) || offset < 0
					|| !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || status !== undefined && !["active", "paused", "completed"].includes(status)) throw inputError();
				const at = time();
				const items = all().map(record => { charge(record, at, false); return summary(record); }).filter(record => !status || record.status === status)
					.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
				return { items: items.slice(offset, offset + limit), total: items.length, offset, limit };
			});
		},
		act(sessionId, input) {
			return serial(async () => {
				const command = commandOf(input), fingerprint = commandFingerprint(command), record = read(sessionId);
				const receipt = record.receipts.find(receipt => receipt.requestId === command.requestId);
				if (receipt) {
					if (receipt.fingerprint !== fingerprint) throw new ShortReviewError("request-conflict", "This request identity belongs to different work.", 409);
					return view(record, time());
				}
				// An interrupted rating replays its original durable identity even
				// though accepting pending work already advanced the revision.
				if (record.pendingRating?.requestId === command.requestId) {
					if (command.action !== "rate" || record.pendingRating.fingerprint !== fingerprint) throw new ShortReviewError("request-conflict", "This rating request belongs to different work.", 409);
					await settleRating(record);
					charge(record, time(), false);
					record.updatedAt = new Date(time()).toISOString(); record.revision++; save(record);
					return view(record, time());
				}
				if (command.expectedRevision !== record.revision) throw new ShortReviewError("revision-conflict", "This review changed in another tab. Reload it before continuing.", 409);
				charge(record, time(), true);
				switch (command.action) {
					case "heartbeat": break;
					case "pause": pause(record, command.reason ?? "user"); break;
					case "resume":
						if (record.status === "completed") throw new ShortReviewError("session-completed", "This review is complete.", 409);
						requireNoRating(record); assertNoOtherActive(record.id, time());
						record.status = "active"; delete record.pauseReason;
						record.lastTickAt = time(); record.leaseExpiresAt = time() + SHORT_REVIEW_ACTIVITY_LEASE_MS;
						break;
					case "finish":
						requireNoRating(record);
						if (record.preparingQuizzes) preparations.get(preparationKey(record.id))?.abort();
						complete(record, "user", time()); break;
					case "reconcile": await settleRating(record); break;
					case "next": {
						requireActive(record); requireNoRating(record);
						if (record.preparingQuizzes && preparations.has(preparationKey(record.id))) break;
						if (record.current && !record.current.needsRefresh) throw new ShortReviewError("current-card-unfinished", "Reveal and rate this card, or finish the session.", 409);
						if (record.elapsedActiveMs >= record.budgetMinutes * 60_000) { complete(record, "budget", time()); break; }
						try {
							const result = await bounded(() => flashcards.next(record.scope));
							charge(record, time(), false);
							delete record.preparingQuizzes;
							record.nextDue = result.nextDue === undefined ? null : new Date(result.nextDue).toISOString();
							if (!result.ticket) complete(record, "selection-empty", time());
							else {
								const presentationId = id(); if (!isShortReviewId(presentationId)) throw inputError();
								// Pin the shuffled choices and answer key to this presentation only.
								record.current = { presentationId, ticketId: result.ticket.id, propositionId: result.ticket.propositionId,
									cueId: result.ticket.cueId, question: result.ticket.question, propositionName: result.ticket.propositionName,
									...variant(record, result.ticket.contentHash), revealed: false, needsRefresh: false };
								record.issue = null;
							}
						} catch { record.issue = { code: "flashcards-unavailable" }; pause(record, "unavailable"); }
						break;
					}
					case "reveal": {
						requireActive(record); requireNoRating(record);
						if (!record.current || record.current.needsRefresh) throw new ShortReviewError("card-refresh-required", "Load the current card again before continuing.", 409);
						const quiz = record.current.quiz;
						if (quiz?.kind === "numeric") {
							if (command.value === undefined) throw inputError();
						} else if (quiz && quiz.kind !== "explain") {
							if (command.choice === undefined || command.choice >= quiz.choices.length) throw inputError();
						} else if (command.choice !== undefined || command.value !== undefined) throw inputError();
						if (record.current.revealed && (command.choice !== quiz?.selectedIndex || command.value !== quiz?.enteredValue)) {
							throw new ShortReviewError("request-conflict", "This question already has an answer.", 409);
						}
						if (!record.current.revealed) try {
							const ticketId = record.current.ticketId;
							const revealed = await bounded(() => flashcards.reveal(ticketId));
							if (quiz?.kind === "numeric") quiz.enteredValue = command.value;
							else if (quiz && quiz.kind !== "explain") quiz.selectedIndex = command.choice;
							record.current.revealed = true; record.current.answer = revealed.answer; record.current.intervals = revealed.intervals; record.issue = null;
						} catch (error) {
							if (classifyFlashcardsReviewError(error)) { record.current.needsRefresh = true; record.issue = { code: "card-refresh-required" }; }
							else { record.issue = { code: "flashcards-unavailable" }; pause(record, "unavailable"); }
						}
						charge(record, time(), false);
						break;
					}
					case "rate": {
						requireActive(record); requireNoRating(record);
						if (!record.current || record.current.needsRefresh) throw new ShortReviewError("card-refresh-required", "Load the current card again before continuing.", 409);
						if (!record.current.revealed) throw new ShortReviewError("reveal-required", "Reveal the answer before rating.", 409);
						const quizCorrect = reviewQuizCorrect(record.current.quiz);
						record.pendingRating = { requestId: command.requestId, fingerprint, ticketId: record.current.ticketId,
							...(quizCorrect !== undefined ? { quizCorrect } : {}),
							rating: command.rating, submittedAt: new Date(time()).toISOString(), uncertain: false };
						record.revision++; record.updatedAt = new Date(time()).toISOString(); save(record);
						await settleRating(record);
						charge(record, time(), false);
						if (record.pendingRating) {
							record.revision++; record.updatedAt = new Date(time()).toISOString(); save(record);
							return view(record, time());
						}
						break;
					}
				}
				return commit(record, command.requestId, fingerprint);
			});
		},
	};
}
