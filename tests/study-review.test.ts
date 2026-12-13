import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import type { ShortReviewCommand, ShortReviewSession, StoredReviewQuiz } from "../src/core/study-review.ts";
import { createStudyHttpResponse } from "../src/server/study/http.ts";
import { createShortReviewService, ShortReviewError, SHORT_REVIEW_ACTIVITY_LEASE_MS } from "../src/server/study/review.ts";
import type { StudyRuntime } from "../src/server/study/runtime.ts";

const nativeError = (code: string) => Object.assign(new Error("Native review rejected."), { code });
const firstCardHash = createHash("sha256").update("Synthetic first card").digest("hex");
type ReviewAction<T = ShortReviewCommand> = T extends ShortReviewCommand ? Omit<T, "requestId" | "expectedRevision"> : never;
type PrepareQuizzes = NonNullable<Parameters<typeof createShortReviewService>[0]["prepareQuizzes"]>;

function fixture(cards = 4) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-short-review-"));
	const directory = path.join(root, "reviews");
	let now = Date.UTC(2026, 10, 29, 12), serial = 0, calls = 0, reveals = 0, applied = 0;
	let failure: "none" | "before" | "after" | "always" = "none";
	const tickets = new Map<string, number>(), receipts = new Map<string, { ticketId: string; rating: number; quizCorrect?: boolean }>();
	const available = Array.from({ length: cards }, (_, i) => i + 1);
	const flashcards = {
		async next(scope: unknown) {
			calls++;
			assert.ok(scope && typeof scope === "object");
			const card = available[0];
			if (!card) return { ticket: null, remaining: 0, nextDue: now + 60_000 };
			const ticketId = `ticket_${++serial}`; tickets.set(ticketId, card);
			return { ticket: { id: ticketId, propositionId: `proposition_${card}`, cueId: `cue_${card}`,
				...(card === 1 ? { contentHash: firstCardHash } : {}),
				question: `Question ${card}?`, propositionName: `Answer hint ${card}` }, remaining: available.length };
		},
		async reveal(ticketId: string) {
			reveals++;
			if (!tickets.has(ticketId)) throw nativeError("FLASHCARDS_REVIEW_EXPIRED");
			return { answer: `Answer ${tickets.get(ticketId)}`, intervals: { 1: 60_000, 2: 120_000, 3: 86_400_000, 4: 172_800_000 } };
		},
		async rate(input: { ticketId: string; rating: 1 | 2 | 3 | 4; requestId: string; quizCorrect?: boolean }) {
			const receipt = receipts.get(input.requestId);
			if (receipt) { assert.deepEqual(receipt, input); return { ok: true as const }; }
			if (failure === "before" || failure === "always") { if (failure === "before") failure = "none"; throw new Error("secret provider detail must never be returned"); }
			if (!tickets.has(input.ticketId)) throw nativeError("FLASHCARDS_REVIEW_EXPIRED");
			applied++; receipts.set(input.requestId, input); tickets.delete(input.ticketId); available.shift();
			if (failure === "after") { failure = "none"; throw new Error("Response was lost after native persistence."); }
			return { ok: true as const };
		},
	};
	const make = (runtimeId = "runtime_a", prepareQuizzes?: PrepareQuizzes) => createShortReviewService({
		directory, flashcards, now: () => now, id: () => `presentation_${++serial}`, runtimeId, prepareQuizzes,
	});
	const service = make();
	let request = 0;
	const act = (state: ShortReviewSession, command: ReviewAction, target = service) => target.act(state.id,
		{ ...command, expectedRevision: state.revision, requestId: `request_${++request}` });
	return {
		root, directory, service, make, act, flashcards, receipts,
		advance(ms: number) { now += ms; },
		clock: () => now,
		fail(mode: typeof failure) { failure = mode; },
		expire() { tickets.clear(); },
		get calls() { return calls; }, get reveals() { return reveals; }, get applied() { return applied; },
		dispose() { fs.rmSync(root, { recursive: true, force: true }); },
	};
}

async function withFixture(test: (f: ReturnType<typeof fixture>) => Promise<void>, cards = 4) {
	const f = fixture(cards); try { await test(f); } finally { f.dispose(); }
}

const isError = (code: string) => (error: unknown) => error instanceof ShortReviewError && error.code === code;

describe("durable short review sessions", () => {
	it("starts idempotently without selecting or rating a card; keeps files private", () => withFixture(async f => {
		const input = { budgetMinutes: 3 as const, requestId: "start_a", scope: { deckIds: ["deck_b", "deck_a", "deck_a"] }, sheetId: "sheet_a" };
		const first = await f.service.start(input), again = await f.service.start({ ...input, scope: { deckIds: ["deck_a", "deck_b"] } });
		assert.equal(first.id, again.id); assert.equal(first.revision, again.revision);
		assert.deepEqual(first.scope, { deckIds: ["deck_a", "deck_b"] }); assert.equal(first.current, null); assert.equal(f.calls, 0); assert.equal(f.applied, 0);
		await assert.rejects(f.service.start({ ...input, budgetMinutes: 5 }), isError("request-conflict"));
		if (process.platform !== "win32") { assert.equal(fs.statSync(f.directory).mode & 0o777, 0o700); assert.equal(fs.statSync(path.join(f.directory, `${first.id}.json`)).mode & 0o777, 0o600); }
	}));
	it("does not reveal the answer or proposition hint in the presentation or history", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 5, requestId: "start_a" });
		state = await f.act(state, { action: "next" });
		assert.equal(state.current?.question, "Question 1?"); assert.equal(state.current?.revealed, false);
		assert.equal(Object.hasOwn(state.current!, "answer"), false); assert.equal(Object.hasOwn(state.current!, "propositionName"), false);
		assert.equal(Object.hasOwn(state.current!, "ticketId"), false);
		const history = await f.service.list(); assert.equal(Object.hasOwn(history.items[0]!, "current"), false);
		await assert.rejects(f.act(state, { action: "rate", rating: 3 }), isError("reveal-required"));
		assert.equal(f.applied, 0);
		state = await f.act(state, { action: "reveal" });
		assert.equal(state.current?.answer, "Answer 1"); assert.equal(state.current?.propositionName, "Answer hint 1");
	}));
	it("keeps a native rating idempotent through repeated transport requests", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 5, requestId: "start_a" });
		state = await f.act(state, { action: "next" }); state = await f.act(state, { action: "reveal" });
		const command: ShortReviewCommand = { action: "rate", rating: 2, expectedRevision: state.revision, requestId: "rate_a" };
		state = await f.service.act(state.id, command);
		assert.equal(state.counts.reviewed, 1); assert.equal(state.counts.hard, 1); assert.equal(state.current, null); assert.equal(f.applied, 1);
		const replay = await f.service.act(state.id, command); assert.equal(replay.revision, state.revision); assert.equal(replay.counts.reviewed, 1); assert.equal(f.applied, 1);
		await assert.rejects(f.service.act(state.id, { ...command, rating: 4 }), isError("request-conflict"));
	}));
	it("rejects stale tab mutations before touching Flashcards", () => withFixture(async f => {
		const state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" });
		await f.act(state, { action: "heartbeat" });
		await assert.rejects(f.act(state, { action: "next" }), isError("revision-conflict"));
		assert.equal(f.calls, 0);
	}));
	it("serializes concurrent handles of one profile and permits only one active session", () => withFixture(async f => {
		const other = f.make();
		const results = await Promise.allSettled([f.service.start({ budgetMinutes: 3, requestId: "start_a" }), other.start({ budgetMinutes: 5, requestId: "start_b" })]);
		assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
		const rejection = results.find(result => result.status === "rejected") as PromiseRejectedResult;
		assert.ok(isError("active-session-exists")(rejection.reason));
		const active = (results.find(result => result.status === "fulfilled") as PromiseFulfilledResult<ShortReviewSession>).value;
		const competing = await Promise.allSettled([
			f.service.act(active.id, { action: "heartbeat", requestId: "tab_a", expectedRevision: active.revision }),
			other.act(active.id, { action: "heartbeat", requestId: "tab_b", expectedRevision: active.revision }),
		]);
		assert.equal(competing.filter(result => result.status === "fulfilled").length, 1);
	}));
	it("counts active time, pauses on hiding, and excludes an hours-long absence", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 5, requestId: "start_a" });
		f.advance(5000); state = await f.act(state, { action: "pause", reason: "hidden" });
		assert.equal(state.status, "paused"); assert.equal(state.elapsedActiveMs, 5000); assert.equal(state.pauseReason, "hidden");
		f.advance(8 * 3_600_000); state = await f.service.get(state.id); assert.equal(state.elapsedActiveMs, 5000);
		state = await f.act(state, { action: "resume" }); f.advance(3000);
		state = await f.act(state, { action: "heartbeat" }); assert.equal(state.elapsedActiveMs, 8000);
		assert.equal(f.applied, 0);
	}));
	it("bounds abandoned time to the activity lease and never resumes on a late heartbeat", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" });
		f.advance(86_400_000); state = await f.service.get(state.id);
		assert.equal(state.status, "paused"); assert.equal(state.pauseReason, "idle"); assert.equal(state.elapsedActiveMs, SHORT_REVIEW_ACTIVITY_LEASE_MS);
		state = await f.act(state, { action: "heartbeat" }); assert.equal(state.status, "paused"); assert.equal(state.leaseExpiresAt, null);
		state = await f.act(state, { action: "resume" }); assert.equal(state.status, "active"); assert.equal(state.elapsedActiveMs, SHORT_REVIEW_ACTIVITY_LEASE_MS);
	}));
	it("stops selecting at budget without grading or hiding the current answer", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" });
		state = await f.act(state, { action: "next" });
		for (let i = 0; i < 36; i++) { f.advance(5000); state = await f.act(state, { action: "heartbeat" }); }
		assert.equal(state.budgetReached, true); assert.equal(state.remainingMs, 0); assert.equal(state.current?.question, "Question 1?"); assert.equal(f.applied, 0);
		state = await f.act(state, { action: "reveal" }); assert.equal(state.current?.answer, "Answer 1");
		state = await f.act(state, { action: "rate", rating: 3 }); assert.equal(f.applied, 1);
		state = await f.act(state, { action: "next" }); assert.equal(state.status, "completed"); assert.equal(state.completionReason, "budget");
		assert.equal(f.calls, 1);
	}));
	it("finishes honestly when there is no selectable card and retains next due", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 10, requestId: "start_a" });
		state = await f.act(state, { action: "next" });
		assert.equal(state.status, "completed"); assert.equal(state.completionReason, "selection-empty"); assert.equal(state.counts.reviewed, 0);
		assert.equal(state.nextDue, new Date(f.clock() + 60_000).toISOString()); assert.equal(f.applied, 0);
	}, 0));
	it("pauses at restart, keeps the displayed card and requires a fresh native ticket", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 5, requestId: "start_a" });
		state = await f.act(state, { action: "next" }); state = await f.act(state, { action: "reveal" });
		f.advance(3_600_000); f.expire(); const fresh = f.make("runtime_b"); state = await fresh.get(state.id);
		assert.equal(state.status, "paused"); assert.equal(state.pauseReason, "restart"); assert.equal(state.current?.needsRefresh, true); assert.equal(state.current?.answer, "Answer 1");
		assert.equal(state.counts.reviewed, 0); assert.equal(f.applied, 0);
		state = await f.act(state, { action: "resume" }, fresh);
		await assert.rejects(f.act(state, { action: "rate", rating: 3 }, fresh), isError("card-refresh-required"));
		state = await f.act(state, { action: "next" }, fresh);
		assert.equal(state.current?.question, "Question 1?"); assert.equal(state.current?.revealed, false); assert.equal(state.current?.needsRefresh, false);
	}));
	it("reconciles a lost native grade response after reboot before another card", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 5, requestId: "start_a" });
		state = await f.act(state, { action: "next" }); state = await f.act(state, { action: "reveal" }); f.fail("after");
		const original: ShortReviewCommand = { action: "rate", rating: 1, requestId: "rate_lost", expectedRevision: state.revision };
		state = await f.service.act(state.id, original);
		assert.equal(f.applied, 1); assert.equal(state.counts.reviewed, 0); assert.equal(state.pendingRating?.requestId, "rate_lost");
		assert.equal(state.issue?.code, "rating-uncertain"); assert.equal(state.status, "paused");
		await assert.rejects(f.act(state, { action: "finish" }), isError("pending-rating"));
		f.expire(); const fresh = f.make("runtime_b"); state = await fresh.get(state.id);
		state = await f.act(state, { action: "reconcile" }, fresh);
		assert.equal(state.counts.reviewed, 1); assert.equal(state.counts.again, 1); assert.equal(state.pendingRating, null); assert.equal(state.current, null); assert.equal(f.applied, 1);
		state = await fresh.act(state.id, original); assert.equal(state.counts.reviewed, 1); assert.equal(f.applied, 1);
	}));
	it("does not invent an accepted grade when a ticket expired without a receipt", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 5, requestId: "start_a" });
		state = await f.act(state, { action: "next" }); state = await f.act(state, { action: "reveal" }); f.fail("before");
		state = await f.act(state, { action: "rate", rating: 4 }); assert.equal(state.pendingRating?.uncertain, true); assert.equal(f.applied, 0);
		f.expire(); const fresh = f.make("runtime_b"); state = await fresh.get(state.id); state = await f.act(state, { action: "reconcile" }, fresh);
		assert.equal(state.counts.reviewed, 0); assert.equal(state.pendingRating, null); assert.equal(state.issue?.code, "rating-not-recorded"); assert.equal(state.current?.needsRefresh, true);
		state = await f.act(state, { action: "resume" }, fresh); state = await f.act(state, { action: "next" }, fresh);
		assert.equal(state.current?.revealed, false); assert.equal(f.applied, 0);
	}));
	it("keeps unknown failures pending and does not expose provider errors", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" });
		state = await f.act(state, { action: "next" }); state = await f.act(state, { action: "reveal" }); f.fail("always");
		state = await f.act(state, { action: "rate", rating: 3 }); state = await f.act(state, { action: "reconcile" });
		assert.equal(state.pendingRating?.uncertain, true); assert.equal(state.counts.reviewed, 0); assert.equal(f.applied, 0);
		assert.equal(JSON.stringify(state).includes("secret provider"), false);
		await assert.rejects(f.act(state, { action: "resume" }), isError("pending-rating"));
	}));
	it("persists pending work before native grading and recovers an outcome-write failure", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 5, requestId: "start_a" });
		state = await f.act(state, { action: "next" }); state = await f.act(state, { action: "reveal" });
		const file = path.join(f.directory, `${state.id}.json`), rename = fs.renameSync;
		let writes = 0;
		try {
			fs.renameSync = ((from, to) => { if (to === file && ++writes === 2) throw Object.assign(new Error("Synthetic disk error"), { code: "EIO" }); return rename(from, to); }) as typeof fs.renameSync;
			await assert.rejects(f.act(state, { action: "rate", rating: 3 }), isError("storage-invalid"));
		} finally { fs.renameSync = rename; }
		assert.equal(f.applied, 1); const saved = JSON.parse(fs.readFileSync(file, "utf8")); assert.ok(saved.pendingRating); assert.equal(saved.counts.reviewed, 0);
		const fresh = f.make("runtime_b"); state = await fresh.get(state.id); state = await f.act(state, { action: "reconcile" }, fresh);
		assert.equal(state.counts.reviewed, 1); assert.equal(f.applied, 1);
	}));
	it("never grades if the pending write was not accepted", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 5, requestId: "start_a" });
		state = await f.act(state, { action: "next" }); state = await f.act(state, { action: "reveal" });
		const file = path.join(f.directory, `${state.id}.json`), rename = fs.renameSync;
		const command: ShortReviewCommand = { action: "rate", rating: 3, requestId: "rate_unpersisted", expectedRevision: state.revision };
		try {
			fs.renameSync = ((from, to) => { if (to === file) throw Object.assign(new Error("Synthetic pending-write error"), { code: "EIO" }); return rename(from, to); }) as typeof fs.renameSync;
			await assert.rejects(f.service.act(state.id, command), isError("storage-invalid"));
		} finally { fs.renameSync = rename; }
		assert.equal(f.applied, 0); assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pendingRating, null);
		state = await f.service.act(state.id, command); assert.equal(f.applied, 1); assert.equal(state.counts.reviewed, 1);
	}));
	it("paginates summaries and isolates distinct profile directories", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" }); state = await f.act(state, { action: "finish" });
		const second = await f.service.start({ budgetMinutes: 10, requestId: "start_b" });
		const page = await f.service.list({ offset: 1, limit: 1 }); assert.equal(page.total, 2); assert.equal(page.items.length, 1);
		assert.equal((await f.service.list({ status: "completed" })).items[0]?.id, state.id);
		const isolated = createShortReviewService({ directory: path.join(f.root, "other-profile"), flashcards: f.flashcards });
		await assert.rejects(isolated.get(second.id), isError("not-found")); assert.equal((await isolated.list()).total, 0);
	}));
	it("rejects invalid input, traversal and corrupt records without resetting them", () => withFixture(async f => {
		await assert.rejects(f.service.start({ budgetMinutes: 7, requestId: "start_a" } as never), isError("invalid-input"));
		await assert.rejects(f.service.get("../private"), isError("invalid-input"));
		await assert.rejects(f.service.list({ limit: 101 }), isError("invalid-input"));
		const state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" });
		const file = path.join(f.directory, `${state.id}.json`); fs.writeFileSync(file, "broken-json", { mode: 0o600 });
		await assert.rejects(f.service.get(state.id), isError("storage-invalid")); assert.equal(fs.readFileSync(file, "utf8"), "broken-json");
	}));
	it("refuses symlinked records and never modifies their referent", () => withFixture(async f => {
		const state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" });
		const file = path.join(f.directory, `${state.id}.json`), elsewhere = path.join(f.root, "untouched.txt");
		fs.writeFileSync(elsewhere, "private sentinel"); fs.unlinkSync(file); fs.symlinkSync(elsewhere, file);
		await assert.rejects(f.service.get(state.id), isError("storage-invalid")); assert.equal(fs.readFileSync(elsewhere, "utf8"), "private sentinel");
	}));
	it("returns copies so callers cannot mutate a saved review", () => withFixture(async f => {
		const state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" }); state.counts.reviewed = 500; state.scope.deckIds = ["forged"];
		const actual = await f.service.get(state.id); assert.equal(actual.counts.reviewed, 0); assert.deepEqual(actual.scope, {});
		assert.equal(actual.id, `review_${createHash("sha256").update(JSON.stringify("start_a")).digest("hex").slice(0, 32)}`);
	}));
	it("times out an uncooperative next operation without stranding the profile queue", () => withFixture(async f => {
		const service = createShortReviewService({ directory: f.directory, flashcards: { ...f.flashcards, next: () => new Promise(() => {}) },
			now: f.clock, runtimeId: "runtime_a", operationTimeoutMs: 10 });
		let state = await service.start({ budgetMinutes: 3, requestId: "start_a" });
		state = await f.act(state, { action: "next" }, service);
		assert.equal(state.status, "paused"); assert.equal(state.issue?.code, "flashcards-unavailable");
		state = await f.act(state, { action: "finish" }, service); assert.equal(state.status, "completed");
		assert.equal(f.applied, 0);
	}));
	it("keeps a timed-out rating pending and reconciles a later native acceptance", () => withFixture(async f => {
		let release!: () => void;
		const service = createShortReviewService({ directory: f.directory, flashcards: { ...f.flashcards, rate: input => new Promise<{ ok: true }>(resolve => {
			release = () => { void f.flashcards.rate(input).then(resolve); };
		}) }, now: f.clock, runtimeId: "runtime_a", operationTimeoutMs: 10 });
		let state = await service.start({ budgetMinutes: 3, requestId: "start_a" });
		state = await f.act(state, { action: "next" }, service); state = await f.act(state, { action: "reveal" }, service);
		state = await f.act(state, { action: "rate", rating: 3 }, service);
		assert.equal(state.pendingRating?.uncertain, true); assert.equal(f.applied, 0);
		release(); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.applied, 1);
		state = await f.act(state, { action: "reconcile" }); assert.equal(state.counts.reviewed, 1); assert.equal(f.applied, 1);
	}));
	it("preserves completed history timestamps and revision across a server restart", () => withFixture(async f => {
		let state = await f.service.start({ budgetMinutes: 3, requestId: "start_a" });
		state = await f.act(state, { action: "finish" }); const updatedAt = state.updatedAt, revision = state.revision;
		f.advance(86_400_000); state = await f.make("runtime_b").get(state.id);
		assert.equal(state.updatedAt, updatedAt); assert.equal(state.revision, revision); assert.equal(state.status, "completed");
	}));
});

const question: StoredReviewQuiz = {
	prompt: "Which number is prime?", choices: ["Four", "Five", "Six"], hint: "Count the divisors.",
	diagram: { alt: "Four through six", height: 100, lines: [[40, 50, 280, 50]], labels: [[40, 35, "4"], [160, 35, "5"], [280, 35, "6"]] },
	correctIndex: 1, explanation: "Five has exactly two positive divisors.",
};

async function startQuiz(f: ReturnType<typeof fixture>) {
	const bank = path.join(f.root, "quiz-bank.json");
	fs.writeFileSync(bank, JSON.stringify({ version: 1, cards: { [firstCardHash]: question } }), { mode: 0o600 });
	const initial = await f.service.start({ budgetMinutes: 3, requestId: "start_quiz" });
	const state = await f.act(initial, { action: "next" });
	assert.ok(state.current?.quiz);
	return { bank, state, quiz: state.current.quiz };
}

describe("mixed quiz and native short reviews", () => {
	it("pins the shuffled question through pauses and bank removal, hides the key and keeps FSRS explicit", () => withFixture(async f => {
		const { bank, state, quiz } = await startQuiz(f);
		assert.deepEqual(quiz.choices.toSorted(), question.choices.toSorted());
		assert.deepEqual(quiz, { prompt: question.prompt, choices: quiz.choices, hint: question.hint, diagram: question.diagram });
		assert.equal(state.current?.question, question.prompt);
		assert.doesNotMatch(JSON.stringify(state), /Question 1|Answer|ticketId|contentHash|correctIndex|selectedIndex|explanation|positive divisors/);
		fs.unlinkSync(bank);
		const paused = await f.act(state, { action: "pause", reason: "hidden" });
		const resumed = await f.act(await f.make().get(paused.id), { action: "resume" });
		assert.deepEqual(resumed.current, state.current);
		assert.equal(f.calls, 1);
		await assert.rejects(f.act(resumed, { action: "rate", rating: 1 }), isError("reveal-required"));
		const wrong = quiz.choices.indexOf("Four"), correct = quiz.choices.indexOf("Five");
		const command = { action: "reveal" as const, choice: wrong, expectedRevision: resumed.revision, requestId: "answer_a" };
		const answered = await f.service.act(resumed.id, command);
		assert.deepEqual(answered.current?.quiz, { ...quiz, selectedIndex: wrong, correctIndex: correct, explanation: question.explanation });
		assert.equal(answered.current?.question, "Question 1?");
		assert.equal(answered.current?.answer, "Answer 1");
		assert.equal(answered.current?.intervals?.[3], 86_400_000);
		assert.deepEqual(await f.service.act(resumed.id, command), answered);
		await assert.rejects(f.service.act(resumed.id, { ...command, choice: correct }), isError("request-conflict"));
		await assert.rejects(f.act(answered, { action: "reveal", choice: correct }), isError("request-conflict"));
		const again = await f.act(await f.act(answered, { action: "pause" }), { action: "resume" });
		assert.deepEqual(again.current, answered.current);
		assert.doesNotMatch(JSON.stringify(await f.service.list()), /quiz|correctIndex|positive divisors/);
		assert.equal(f.reveals, 1);
		assert.equal(f.applied, 0);
		assert.equal(again.counts.reviewed, 0);
		const rated = await f.act(again, { action: "rate", rating: 2 });
		assert.equal(f.applied, 1);
		assert.equal([...f.receipts.values()][0]?.quizCorrect, false);
		assert.equal(rated.counts.hard, 1);
		const classic = await f.act(rated, { action: "next" });
		assert.equal(classic.current?.quiz, undefined);
		await assert.rejects(f.act(classic, { action: "reveal", choice: 0 }), isError("invalid-input"));
		await assert.rejects(f.act(classic, { action: "reveal", value: "4" }), isError("invalid-input"));
		assert.equal((await f.act(classic, { action: "reveal" })).current?.answer, "Answer 2");
	}));

	it("validates choice in the HTTP request and against the actual number of options", () => withFixture(async f => {
		const { state, quiz } = await startQuiz(f);
		const http = createStudyHttpResponse({ getRuntime: () => ({ reviews: f.service, changed() {} } as unknown as StudyRuntime) });
		const send = (payload: object) => http(new Request(`http://localhost/api/study/reviews/${state.id}/actions`, {
			method: "POST", headers: { Origin: "http://localhost", "x-learnharness-study": "1", "Content-Type": "application/json" },
			body: JSON.stringify({ expectedRevision: state.revision, requestId: "answer", action: "reveal", ...payload }),
		}));
		for (const payload of [{}, { choice: null }, { choice: false }, { choice: "0" }, { choice: -1 }, { choice: 1.5 },
			{ choice: 3 }, { choice: 4 }, { value: "4" }, { choice: 0, value: "4" }, { choice: 0, correctIndex: 0 }, { action: "heartbeat", choice: 1 }]) {
			const rejected = await send(payload);
			assert.equal(rejected.status, 400, JSON.stringify(payload));
			assert.doesNotMatch(await rejected.text(), /correctIndex|positive divisors/);
		}
		await assert.rejects(f.act(state, { action: "reveal", choice: -1 }), isError("invalid-input"));
		await assert.rejects(f.act(state, { action: "reveal", choice: 0.5 }), isError("invalid-input"));
		assert.equal(f.reveals, 0);
		assert.deepEqual(await f.service.get(state.id), state);
		const accepted = await send({ choice: 0 });
		assert.equal(accepted.status, 200);
		assert.equal(accepted.headers.get("cache-control"), "no-store");
		const body = await accepted.json() as ShortReviewSession;
		assert.equal(body.current?.quiz?.selectedIndex, 0);
		assert.equal(body.current?.quiz?.correctIndex, quiz.choices.indexOf("Five"));
		assert.equal(f.applied, 0);
	}));

	it("never publishes a correction if the native presentation expired", () => withFixture(async f => {
		const { state, quiz } = await startQuiz(f);
		f.expire();
		const result = await f.act(state, { action: "reveal", choice: 0 });
		assert.equal(result.issue?.code, "card-refresh-required");
		assert.equal(result.current?.revealed, false);
		assert.deepEqual(result.current?.quiz, quiz);
		assert.deepEqual((await f.service.get(state.id)).current, result.current);
		assert.equal(f.applied, 0);
	}));

	it("preserves the answer on restart but requires a fresh presentation before rating", () => withFixture(async f => {
		const { state, quiz } = await startQuiz(f);
		const answered = await f.act(state, { action: "reveal", choice: quiz.choices.indexOf("Five") });
		f.expire();
		const fresh = f.make("runtime_b");
		const restarted = await fresh.get(state.id);
		assert.equal(restarted.pauseReason, "restart");
		assert.equal(restarted.current?.needsRefresh, true);
		assert.deepEqual(restarted.current?.quiz, answered.current?.quiz);
		const resumed = await f.act(restarted, { action: "resume" }, fresh);
		await assert.rejects(f.act(resumed, { action: "rate", rating: 3 }, fresh), isError("card-refresh-required"));
		await assert.rejects(f.act(resumed, { action: "reveal", choice: 1 }, fresh), isError("card-refresh-required"));
		const next = await f.act(resumed, { action: "next" }, fresh);
		assert.notEqual(next.current?.presentationId, state.current?.presentationId);
		assert.equal(next.current?.revealed, false);
		assert.ok(next.current?.quiz);
		assert.doesNotMatch(JSON.stringify(next), /correctIndex|selectedIndex|explanation/);
		assert.equal(f.applied, 0);
	}));

	it("rejects out-of-range keys and selections inconsistent with the saved reveal state", () => withFixture(async f => {
		const { state } = await startQuiz(f);
		const file = path.join(f.directory, `${state.id}.json`);
		const original = fs.readFileSync(file, "utf8");
		for (const invalid of [{ selectedIndex: 0 }, { correctIndex: 3 }]) {
			const record = JSON.parse(original);
			Object.assign(record.current.quiz, invalid);
			fs.writeFileSync(file, JSON.stringify(record));
			await assert.rejects(f.service.get(state.id), isError("storage-invalid"));
		}
		fs.writeFileSync(file, original);
		await f.act(state, { action: "reveal", choice: 0 });
		const answered = JSON.parse(fs.readFileSync(file, "utf8"));
		delete answered.current.quiz.selectedIndex;
		fs.writeFileSync(file, JSON.stringify(answered));
		await assert.rejects(f.service.get(state.id), isError("storage-invalid"));
	}));
});

const prepareInput = { budgetMinutes: 3 as const, requestId: "prepare", scope: { deckIds: ["deck_one"] } };

const numeric: StoredReviewQuiz = {
	kind: "numeric", level: "apply", prompt: "Potential at B?", hint: "Check the sign.", choices: [],
	unit: "V", correctValue: "-1.2", explanation: "Subtract the reference potential.",
};

async function present(f: ReturnType<typeof fixture>, quiz: StoredReviewQuiz) {
	const service = f.make("runtime_a", async () => ({ [firstCardHash]: quiz }));
	return f.act(await service.start(prepareInput), { action: "next" }, service);
}

describe("adaptive short review answers", () => {
	it("keeps the decimal key private, validates the HTTP payload, and replays the exact submission", () => withFixture(async f => {
		const state = await present(f, numeric);
		assert.deepEqual(state.current?.quiz, { kind: "numeric", level: "apply", prompt: numeric.prompt, choices: [], hint: numeric.hint, unit: "V" });
		assert.doesNotMatch(JSON.stringify(state), /correctValue|enteredValue|isCorrect|explanation|Subtract|Question 1|Answer 1/);
		const http = createStudyHttpResponse({ getRuntime: () => ({ reviews: f.service, changed() {} } as unknown as StudyRuntime) });
		const send = (payload: object) => http(new Request(`http://localhost/api/study/reviews/${state.id}/actions`, {
			method: "POST", headers: { Origin: "http://localhost", "x-learnharness-study": "1", "Content-Type": "application/json" },
			body: JSON.stringify({ expectedRevision: state.revision, requestId: "answer", action: "reveal", ...payload }),
		}));
		for (const bad of [{}, { choice: 1 }, { value: 1 }, { value: null }, { value: "1 V" }, { value: "1e9" },
			{ value: "2", choice: 0 }, { action: "pause", value: "2" }, { value: "2", isCorrect: true }, { value: "2", quizCorrect: true }]) {
			assert.equal((await send(bad)).status, 400, JSON.stringify(bad));
		}
		assert.equal(f.reveals, 0);
		const submitted = { value: "−1,20" };
		const accepted = await send(submitted);
		assert.equal(accepted.status, 200);
		const answered = await accepted.json() as ShortReviewSession;
		assert.deepEqual(answered.current?.quiz, { ...numeric, enteredValue: submitted.value, isCorrect: true });
		assert.deepEqual(await (await send(submitted)).json(), answered);
		assert.equal((await send({ value: "2" })).status, 409);
		await assert.rejects(f.act(answered, { action: "reveal", value: "3" }), isError("request-conflict"));
		const resumed = await f.act(await f.act(answered, { action: "pause" }), { action: "resume" });
		assert.deepEqual(resumed.current, answered.current);
		assert.equal(f.reveals, 1);
		assert.equal(f.applied, 0);
		await f.act(resumed, { action: "rate", rating: 2 });
		assert.equal([...f.receipts.values()][0]?.quizCorrect, true);
	}));

	it("retains an incorrect result even when marked Easy and a lost acknowledgment requires reconciliation", () => withFixture(async f => {
		const state = await present(f, numeric);
		const answered = await f.act(state, { action: "reveal", value: "1,2" });
		assert.equal(answered.current?.quiz?.isCorrect, false);
		f.fail("after");
		const pending = await f.act(answered, { action: "rate", rating: 4 });
		assert.ok(pending.pendingRating?.uncertain);
		assert.equal(f.receipts.get(pending.pendingRating.requestId)?.quizCorrect, false);
		assert.equal(f.receipts.get(pending.pendingRating.requestId)?.rating, 4);
		const fresh = f.make("runtime_b");
		const result = await f.act(await fresh.get(state.id), { action: "reconcile" }, fresh);
		assert.equal(result.counts.easy, 1);
		assert.equal(f.applied, 1);
	}));

	it("retries pre-upgrade pending QCM ratings without changing the saved native request", () => withFixture(async f => {
		const { state, quiz } = await startQuiz(f);
		const answered = await f.act(state, { action: "reveal", choice: quiz.choices.indexOf("Five") });
		f.fail("after");
		const pending = await f.act(answered, { action: "rate", rating: 3 });
		const receipt = f.receipts.get(pending.pendingRating!.requestId)!;
		assert.equal(receipt.quizCorrect, true);
		const file = path.join(f.directory, `${state.id}.json`);
		const record = JSON.parse(fs.readFileSync(file, "utf8"));
		record.pendingRating.quizCorrect = false;
		fs.writeFileSync(file, JSON.stringify(record));
		await assert.rejects(f.service.get(state.id), isError("storage-invalid"));
		// Before adaptive quizzes neither the receipt nor pending request
		// carried objective correctness. Native replay requires exact equality.
		delete record.pendingRating.quizCorrect;
		delete receipt.quizCorrect;
		fs.writeFileSync(file, JSON.stringify(record));
		const fresh = f.make("runtime_b");
		const result = await f.act(await fresh.get(state.id), { action: "reconcile" }, fresh);
		assert.equal(result.counts.good, 1);
		assert.equal(f.applied, 1);
	}));

	it("reveals a self-comparison solution only on demand and records no invented correctness", () => withFixture(async f => {
		const explain: StoredReviewQuiz = {
			kind: "explain", level: "challenge", prompt: "Explain the reading.", choices: [], solution: "The switch is open.",
			hint: "Follow the circuit.", explanation: "The path to ground is interrupted.",
		};
		const state = await present(f, explain);
		assert.equal(state.current?.quiz?.kind, "explain");
		assert.doesNotMatch(JSON.stringify(state), /solution|explanation|switch is open|ground|Answer 1/);
		await assert.rejects(f.act(state, { action: "reveal", value: "5" }), isError("invalid-input"));
		await assert.rejects(f.act(state, { action: "reveal", choice: 0 }), isError("invalid-input"));
		const answered = await f.act(state, { action: "reveal" });
		assert.deepEqual(answered.current?.quiz, explain);
		assert.deepEqual((await f.service.get(state.id)).current, answered.current);
		assert.equal(f.applied, 0);
		await f.act(answered, { action: "rate", rating: 3 });
		assert.equal(f.applied, 1);
		assert.equal(Object.hasOwn([...f.receipts.values()][0]!, "quizCorrect"), false);
	}));

	it("rejects numeric submissions planted in a batch or inconsistent with a saved reveal", () => withFixture(async f => {
		const rejected = await present(f, { ...numeric, enteredValue: "42" });
		assert.equal(rejected.current?.quizUnavailable, true);
		assert.equal(rejected.current?.quiz, undefined);
		await f.act(rejected, { action: "finish" });
		const { state } = await startQuiz(f);
		const file = path.join(f.directory, `${state.id}.json`);
		const record = JSON.parse(fs.readFileSync(file, "utf8"));
		record.current.quiz = { ...numeric, enteredValue: "42" };
		fs.writeFileSync(file, JSON.stringify(record));
		await assert.rejects(f.service.get(state.id), isError("storage-invalid"));
	}));
});

const verified = { [firstCardHash]: question, ["b".repeat(64)]: { ...question, prompt: "Unseen second question" } };
function pendingBatch() {
	let resolve!: (value: typeof verified) => void;
	const result = new Promise<typeof verified>(done => { resolve = done; });
	const signals: AbortSignal[] = [];
	const prepare: PrepareQuizzes = (scope, signal) => {
		signals.push(signal);
		assert.deepEqual(scope, prepareInput.scope);
		return result;
	};
	return { prepare, signals, async finish() { resolve(verified); await new Promise(done => setImmediate(done)); } };
}

describe("per-session quiz preparation", () => {
	it("admits a single batch across handles and starts the clock only with the first card", () => withFixture(async f => {
		const batch = pendingBatch(), first = f.make("runtime_a", batch.prepare), other = f.make("runtime_a", batch.prepare);
		const [start, replay] = await Promise.all([first.start(prepareInput), other.start(prepareInput)]);
		assert.deepEqual(start, replay);
		assert.equal(start.preparingQuizzes, true);
		assert.equal(batch.signals.length, 1);
		let state = start;
		for (let i = 0; i < 4; i++) {
			f.advance(10_000);
			state = await f.act(state, { action: "next" }, other);
			assert.equal(state.preparingQuizzes, true);
			assert.equal(state.current, null);
			assert.equal(state.elapsedActiveMs, 0);
		}
		state = await f.act(state, { action: "pause" });
		f.advance(60_000);
		await batch.finish();
		assert.deepEqual(await first.get(state.id), state);
		assert.doesNotMatch(JSON.stringify(await first.list()), /preparingQuizzes|preparedQuizzes|Unseen second question/);
		assert.equal(f.calls, 0);
		assert.equal(f.applied, 0);
		const fresh = f.make("runtime_b", batch.prepare);
		state = await fresh.start(prepareInput);
		assert.equal(state.pauseReason, "restart");
		state = await f.act(state, { action: "resume" }, fresh);
		const next = { action: "next" as const, requestId: "load", expectedRevision: state.revision };
		state = await fresh.act(state.id, next);
		assert.deepEqual(await fresh.act(state.id, next), state);
		assert.equal(state.elapsedActiveMs, 0);
		assert.equal(state.preparingQuizzes, undefined);
		assert.equal(state.current?.quiz?.prompt, question.prompt);
		assert.doesNotMatch(JSON.stringify(state), /correctIndex|preparedQuizzes|Unseen second question|positive divisors/);
		assert.equal(f.calls, 1);
		assert.equal(batch.signals.length, 1);
		f.advance(4_000);
		state = await f.act(state, { action: "reveal", choice: 1 }, fresh);
		assert.equal(state.elapsedActiveMs, 4_000);
		assert.equal(state.current?.quiz?.correctIndex, state.current?.quiz?.choices.indexOf("Five"));
		assert.equal(f.applied, 0);
		const restarted = f.make("runtime_c", batch.prepare);
		state = await f.act(await restarted.get(state.id), { action: "resume" }, restarted);
		state = await f.act(state, { action: "next" }, restarted);
		assert.equal(state.current?.question, "Question 1?");
		assert.equal(state.current?.quiz, undefined);
		assert.equal(state.current?.quizUnavailable, undefined);
		assert.equal(batch.signals.length, 1);
		await f.act(state, { action: "finish" }, restarted);
		assert.doesNotMatch(fs.readFileSync(path.join(f.directory, `${state.id}.json`), "utf8"), /preparedQuizzes|Unseen second question/);
	}));

	it("only uses the private bank when disabled or outside the targeted batch", async () => {
		const cases: Array<[PrepareQuizzes, boolean]> = [
			[async () => undefined, true], [async () => ({ ["c".repeat(64)]: null }), true],
			[async () => ({}), false], [async () => ({ [firstCardHash]: null }), false],
			[async () => ({ [firstCardHash]: { ...question, selectedIndex: 0 } }), false],
			[async () => { throw new Error("private provider failure"); }, false],
		];
		for (const [prepare, bankAllowed] of cases) await withFixture(async f => {
			fs.writeFileSync(path.join(f.root, "quiz-bank.json"), JSON.stringify({ version: 1, cards: { [firstCardHash]: question } }), { mode: 0o600 });
			const service = f.make("runtime_a", prepare);
			const state = await f.act(await service.start(prepareInput), { action: "next" });
			assert.equal(state.current?.quiz?.prompt, bankAllowed ? question.prompt : undefined);
			assert.equal(state.current?.quizUnavailable, bankAllowed ? undefined : true);
			assert.equal(state.current?.question, bankAllowed ? question.prompt : "Question 1?");
			assert.doesNotMatch(JSON.stringify(state), /private provider failure|correctIndex|selectedIndex/);
		});
	});

	it("does not turn a lost polling receipt into a second ticket after preparation settles", () => withFixture(async f => {
		const batch = pendingBatch(), service = f.make("runtime_a", batch.prepare);
		const start = await service.start(prepareInput);
		const poll = { action: "next" as const, requestId: "poll", expectedRevision: start.revision };
		const waiting = await service.act(start.id, poll);
		await batch.finish();
		assert.deepEqual(await service.act(start.id, poll), waiting);
		assert.equal(f.calls, 0);
		const ready = await f.act(waiting, { action: "next" });
		assert.equal(ready.current?.quiz?.prompt, question.prompt);
		assert.deepEqual(await service.act(start.id, poll), ready);
		assert.equal(f.calls, 1);
	}));

	it("refuses corrupt private batches without wiping them or generating a replacement", () => withFixture(async f => {
		const batch = pendingBatch(), service = f.make("runtime_a", batch.prepare);
		const state = await service.start(prepareInput);
		await batch.finish();
		const file = path.join(f.directory, `${state.id}.json`);
		const record = JSON.parse(fs.readFileSync(file, "utf8"));
		record.preparedQuizzes[firstCardHash].correctIndex = -1;
		const damaged = JSON.stringify(record);
		fs.writeFileSync(file, damaged);
		await assert.rejects(service.start(prepareInput), isError("storage-invalid"));
		await assert.rejects(f.act(state, { action: "next" }), isError("storage-invalid"));
		assert.equal(fs.readFileSync(file, "utf8"), damaged);
		assert.equal(batch.signals.length, 1);
		assert.equal(f.calls, 0);
	}));

	it("aborts pending work on finish without affecting a matching session ID in another profile", () => withFixture(async f => {
		await withFixture(async other => {
			const batch = pendingBatch(), secondBatch = pendingBatch();
			const a = await f.make("runtime_a", batch.prepare).start(prepareInput);
			const b = await other.make("runtime_a", secondBatch.prepare).start(prepareInput);
			assert.equal(a.id, b.id);
			const ended = await f.act(a, { action: "finish" });
			assert.equal(batch.signals[0]?.aborted, true);
			assert.equal(secondBatch.signals[0]?.aborted, false);
			await batch.finish(); await secondBatch.finish();
			assert.deepEqual(await f.service.get(a.id), ended);
			assert.equal((await other.act(b, { action: "next" })).current?.quiz?.prompt, question.prompt);
			assert.equal(f.calls, 0);
		});
	}));

	it("does not start a second preparation after an interrupted runtime", () => withFixture(async f => {
		const batch = pendingBatch(), service = f.make("runtime_a", batch.prepare);
		const start = await service.start(prepareInput);
		const fresh = f.make("runtime_b", batch.prepare);
		const restored = await fresh.start(prepareInput);
		assert.equal(restored.id, start.id);
		assert.equal(batch.signals[0]?.aborted, true);
		await batch.finish();
		const resumed = await f.act(restored, { action: "resume" }, fresh);
		const next = await f.act(resumed, { action: "next" }, fresh);
		assert.equal(next.current?.quizUnavailable, true);
		assert.equal(next.current?.quiz, undefined);
		assert.equal(batch.signals.length, 1);
	}));

	it("expires uncooperative preparation after 150 seconds even when the learner is away", t => withFixture(async f => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const batch = pendingBatch();
		let state = await f.make("runtime_a", batch.prepare).start(prepareInput);
		f.advance(150_000); t.mock.timers.tick(150_000);
		assert.equal(batch.signals[0]?.aborted, true);
		state = await f.service.get(state.id);
		assert.equal(state.pauseReason, "idle");
		assert.equal(state.elapsedActiveMs, 0);
		state = await f.act(state, { action: "resume" });
		state = await f.act(state, { action: "next" });
		assert.equal(state.current?.quizUnavailable, true);
		await batch.finish();
		assert.deepEqual(await f.service.get(state.id), state);
	}));
});
