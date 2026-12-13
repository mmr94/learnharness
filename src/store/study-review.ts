import * as fs from "node:fs";
import * as path from "node:path";
import { isShortReviewNativeId, isStoredReviewQuiz, reviewQuizCorrect } from "../core/study-review.ts";
import type {
	ShortReviewCompletionReason, ShortReviewCounts, ShortReviewIssue, ShortReviewMinutes,
	ShortReviewPauseReason, ShortReviewRating, ShortReviewScope, ShortReviewStatus, StoredReviewQuiz,
} from "../core/study-review.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export interface StoredShortReviewCurrent {
	presentationId: string;
	ticketId: string;
	propositionId: string;
	cueId: string;
	question: string;
	propositionName: string;
	quiz?: StoredReviewQuiz;
	quizUnavailable?: true;
	revealed: boolean;
	needsRefresh: boolean;
	answer?: string;
	intervals?: Record<ShortReviewRating, number>;
}

export interface StoredShortReviewPending {
	requestId: string;
	fingerprint: string;
	ticketId: string;
	rating: ShortReviewRating;
	/** Preserve the original native request, including absence on pre-upgrade retries. */
	quizCorrect?: boolean;
	submittedAt: string;
	uncertain: boolean;
}

export interface StoredShortReviewReceipt { requestId: string; fingerprint: string }

export interface StoredShortReview {
	schemaVersion: 1;
	id: string;
	startRequestId: string;
	startFingerprint: string;
	runtimeId: string;
	revision: number;
	status: ShortReviewStatus;
	budgetMinutes: ShortReviewMinutes;
	elapsedActiveMs: number;
	lastTickAt: number | null;
	leaseExpiresAt: number | null;
	counts: ShortReviewCounts;
	createdAt: string;
	updatedAt: string;
	completedAt?: string;
	pauseReason?: ShortReviewPauseReason;
	completionReason?: ShortReviewCompletionReason;
	sheetId?: string;
	scope: ShortReviewScope;
	preparingQuizzes?: true;
	/** Omitted allows the private bank. Empty means preparation failed.
	 * Rejected (null) and already presented variants never fall through to the bank. */
	preparedQuizzes?: Record<string, StoredReviewQuiz | null | "used">;
	current: StoredShortReviewCurrent | null;
	pendingRating: StoredShortReviewPending | null;
	issue: ShortReviewIssue | null;
	nextDue: string | null;
	receipts: StoredShortReviewReceipt[];
}

const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SHORT_REVIEW_RECEIPTS = 4096;
/** This stricter identity is only for our own file/session/presentation IDs. */
export const isShortReviewId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export const isShortReviewRequestId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9:_-]{1,160}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const iso = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const fingerprint = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const text = (value: unknown, max: number) => typeof value === "string" && Buffer.byteLength(value) <= max;
const oneOf = (value: unknown, values: readonly unknown[]) => values.includes(value);

/** Reject corrupt data rather than replacing it with an empty session. */
function validate(value: unknown, id: string): StoredShortReview {
	const bad = () => { throw new Error("Corrupt or unsupported short review record."); };
	if (!object(value) || value.schemaVersion !== 1 || value.id !== id || !isShortReviewId(id)
		|| !isShortReviewRequestId(value.startRequestId) || !fingerprint(value.startFingerprint)
		|| !isShortReviewId(value.runtimeId) || !integer(value.revision)
		|| !oneOf(value.status, ["active", "paused", "completed"]) || !oneOf(value.budgetMinutes, [3, 5, 10])
		|| !finite(value.elapsedActiveMs) || !iso(value.createdAt) || !iso(value.updatedAt)
		|| !(value.lastTickAt === null || finite(value.lastTickAt)) || !(value.leaseExpiresAt === null || finite(value.leaseExpiresAt))) return bad();
	if (!object(value.counts) || !["reviewed", "again", "hard", "good", "easy"].every(key => integer((value.counts as Record<string, unknown>)[key]))) return bad();
	const counts = value.counts as unknown as ShortReviewCounts;
	if (counts.reviewed !== counts.again + counts.hard + counts.good + counts.easy) return bad();
	if (value.status === "active" ? value.lastTickAt === null || value.leaseExpiresAt === null : value.lastTickAt !== null || value.leaseExpiresAt !== null) return bad();
	if (value.completedAt !== undefined && !iso(value.completedAt)) return bad();
	if (value.pauseReason !== undefined && !oneOf(value.pauseReason, ["user", "hidden", "idle", "restart", "unavailable", "uncertain-rating"])) return bad();
	if (value.completionReason !== undefined && !oneOf(value.completionReason, ["user", "budget", "selection-empty"])) return bad();
	if (value.sheetId !== undefined && !isShortReviewId(value.sheetId)) return bad();
	if (value.preparingQuizzes !== undefined && (value.preparingQuizzes !== true || value.status === "completed" || value.current !== null)) return bad();
	if (value.preparedQuizzes !== undefined && (!object(value.preparedQuizzes) || value.status === "completed"
		|| !Object.entries(value.preparedQuizzes).every(([hash, quiz]) => fingerprint(hash)
			&& (quiz === null || quiz === "used" || isStoredReviewQuiz(quiz) && quiz.selectedIndex === undefined && quiz.enteredValue === undefined)))) return bad();
	if (!object(value.scope) || Object.keys(value.scope).some(key => !["deckIds", "propositionIds", "cueIds"].includes(key))) return bad();
	for (const entries of Object.values(value.scope)) if (!Array.isArray(entries) || entries.length > 1000 || !entries.every(isShortReviewNativeId) || new Set(entries).size !== entries.length) return bad();
	if (value.current !== null) {
		const current = value.current;
		if (!object(current) || !isShortReviewId(current.presentationId) || !["ticketId", "propositionId", "cueId"].every(key => isShortReviewNativeId(current[key]))
			|| !text(current.question, 128 * 1024) || !text(current.propositionName, 128 * 1024)
			|| typeof current.revealed !== "boolean" || typeof current.needsRefresh !== "boolean") return bad();
		if (current.quiz !== undefined) {
			if (!isStoredReviewQuiz(current.quiz)) return bad();
			// Self-explanation has no objectively graded input. For both other
			// formats an answer must exist precisely when the card is revealed.
			if (current.quiz.kind !== "explain" && (reviewQuizCorrect(current.quiz) !== undefined) !== current.revealed) return bad();
		}
		if (current.quizUnavailable !== undefined && (current.quizUnavailable !== true || current.quiz !== undefined)) return bad();
		if (current.revealed) {
			if (!text(current.answer, 256 * 1024) || !object(current.intervals) || ![1, 2, 3, 4].every(key => finite((current.intervals as Record<number, unknown>)[key]))) return bad();
		} else if (current.answer !== undefined || current.intervals !== undefined) return bad();
	}
	if (value.pendingRating !== null) {
		const pending = value.pendingRating;
		if (!object(pending) || !isShortReviewRequestId(pending.requestId) || !fingerprint(pending.fingerprint)
			|| !isShortReviewNativeId(pending.ticketId) || !oneOf(pending.rating, [1, 2, 3, 4]) || !iso(pending.submittedAt) || typeof pending.uncertain !== "boolean"
			|| !object(value.current) || !value.current.revealed || pending.ticketId !== value.current.ticketId) return bad();
		if (pending.quizCorrect !== undefined && (!isStoredReviewQuiz(value.current.quiz)
			|| pending.quizCorrect !== reviewQuizCorrect(value.current.quiz))) return bad();
	}
	if (value.issue !== null && (!object(value.issue) || !oneOf(value.issue.code, ["flashcards-unavailable", "rating-uncertain", "rating-not-recorded", "card-refresh-required"]))) return bad();
	if (!(value.nextDue === null || iso(value.nextDue))) return bad();
	if (!Array.isArray(value.receipts) || value.receipts.length > MAX_SHORT_REVIEW_RECEIPTS
		|| !value.receipts.every(receipt => object(receipt) && isShortReviewRequestId(receipt.requestId) && fingerprint(receipt.fingerprint))
		|| new Set(value.receipts.map(receipt => receipt.requestId)).size !== value.receipts.length) return bad();
	return value as unknown as StoredShortReview;
}

/** One atomic file per short session. It is deliberately separate from the
 * Flashcards store, whose schedule and grade receipts remain plugin-owned. */
export function createShortReviewStore(directory: string) {
	const root = path.resolve(/* turbopackIgnore: true */ directory);
	const fileFor = (id: string) => {
		if (!isShortReviewId(id)) throw new Error("Invalid short review identity.");
		return path.join(/* turbopackIgnore: true */ root, `${id}.json`);
	};
	const exists = () => {
		let info: fs.Stats;
		try { info = fs.lstatSync(/* turbopackIgnore: true */ root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Unsafe short review directory.");
		return true;
	};
	const get = (id: string): StoredShortReview | null => {
		const file = fileFor(id);
		if (!exists()) return null;
		let descriptor: number;
		try {
			if (fs.lstatSync(/* turbopackIgnore: true */ file).isSymbolicLink()) throw new Error("Unsafe short review record.");
			descriptor = fs.openSync(/* turbopackIgnore: true */ file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
		}
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
		try {
			const info = fs.fstatSync(descriptor);
			if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error("Unsafe or oversized short review record.");
			return structuredClone(validate(JSON.parse(fs.readFileSync(descriptor, "utf8")), id));
		} finally { fs.closeSync(descriptor); }
	};
	return {
		root,
		get,
		list(): StoredShortReview[] {
			if (!exists()) return [];
			const files = fs.readdirSync(/* turbopackIgnore: true */ root).filter(file => file.endsWith(".json"));
			if (files.length > 10_000) throw new Error("Too many short review records.");
			return files.map(file => {
				const record = get(file.slice(0, -5));
				if (!record) throw new Error("A short review record disappeared during listing.");
				return record;
			});
		},
		save(record: StoredShortReview) {
			const data = JSON.stringify(record);
			if (Buffer.byteLength(data) > MAX_FILE_BYTES) throw new Error("Short review record is too large.");
			validate(JSON.parse(data), record.id);
			if (!exists()) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
			if (!exists()) throw new Error("Short review directory is unavailable.");
			if (process.platform !== "win32") fs.chmodSync(root, 0o700);
			const file = fileFor(record.id);
			try { if (fs.lstatSync(file).isSymbolicLink()) throw new Error("Unsafe short review record."); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
			writeFileAtomicSync(file, data, { mode: 0o600 });
			if (process.platform !== "win32") { const descriptor = fs.openSync(root, "r"); try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); } }
		},
	};
}
