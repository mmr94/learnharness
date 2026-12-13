import assert from "node:assert/strict";
import { test } from "node:test";
import { StudyRequestError } from "../lib/study-client.ts";
import { createShortReviewController, remainingReviewMs, reviewClock } from "../components/review/controller.ts";
import type { ShortReviewApi } from "../components/review/api.ts";
import type { ShortReviewCommand, ShortReviewSession } from "../src/core/study-review.ts";

function session(patch: Partial<ShortReviewSession> = {}): ShortReviewSession {
	return {
		id: "review-fixture", revision: 1, status: "active", budgetMinutes: 5,
		elapsedActiveMs: 0, remainingMs: 300_000, budgetReached: false,
		counts: { reviewed: 0, again: 0, hard: 0, good: 0, easy: 0 },
		createdAt: "2026-11-29T12:00:00.000Z", updatedAt: "2026-11-29T12:00:00.000Z",
		scope: {}, current: { presentationId: "presentation-1", propositionId: "proposition-1", cueId: "cue-1", question: "Question", revealed: true, needsRefresh: false, answer: "Answer" },
		pendingRating: null, issue: null, leaseExpiresAt: "2026-11-29T12:00:15.000Z", nextDue: null,
		...patch,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
	return { promise, resolve, reject };
}

function fixture(patch: Partial<ShortReviewApi> = {}) {
	let sequence = 0;
	const api: ShortReviewApi = {
		readiness: async () => ({ duePropositions: 1, newAvailable: 0, nextDue: null }),
		list: async () => ({ items: [], total: 0, offset: 0, limit: 10 }),
		get: async () => session(), start: async () => session({ current: null }),
		act: async () => session(), ...patch,
	};
	return createShortReviewController({ api, requestId: () => `request-${++sequence}`, now: () => Date.parse("2026-11-29T12:00:00Z") });
}

test("short review reserves start synchronously and does not select or rate a card implicitly", async () => {
	const waiting = deferred<ShortReviewSession>();
	let starts = 0, acts = 0;
	const controller = fixture({ start: async () => { starts++; return waiting.promise; }, act: async () => { acts++; return session(); } });
	const first = controller.start(3), second = controller.start(3);
	assert.equal(starts, 1);
	assert.equal(await second, null);
	waiting.resolve(session({ budgetMinutes: 3, current: null })); await first;
	assert.equal(acts, 0, "starting is not permission to reveal or rate");
	assert.equal(controller.getSnapshot().session?.budgetMinutes, 3);
	assert.equal(controller.getSnapshot().pending, null);
});

test("a lost rating response reuses the exact request and receipt rather than grading twice", async () => {
	const calls: ShortReviewCommand[] = [];
	const receipts = new Set<string>();
	let accepted = 0;
	const result = session({ revision: 2, current: null, counts: { reviewed: 1, again: 0, hard: 0, good: 1, easy: 0 } });
	const controller = fixture({ act: async (_id, command) => {
		calls.push(command);
		if (!receipts.has(command.requestId)) { receipts.add(command.requestId); accepted++; throw new StudyRequestError("network_error", "fixture transport lost", 0, undefined, true); }
		return result;
	} });
	await controller.load("review-fixture");
	assert.equal(await controller.act("rate", { rating: 3 }), null);
	assert.ok(controller.getSnapshot().pending);
	assert.equal(controller.getSnapshot().error?.uncertain, true);
	assert.equal(await controller.act("rate", { rating: 1 }), null, "another grade is blocked while the previous result is uncertain");
	await controller.retry();
	assert.equal(accepted, 1);
	assert.equal(calls.length, 2);
	assert.deepEqual(calls[1], calls[0]);
	assert.equal(controller.getSnapshot().session?.counts.reviewed, 1);
	assert.equal(controller.getSnapshot().pending, null);
});

test("quiz reveal reserves one valid choice and retries it unchanged, including index zero", async () => {
	const commands: ShortReviewCommand[] = [];
	const quiz = { prompt: "2 + 2", choices: ["4", "5"], hint: "Double two" };
	const start = session({ current: { ...session().current!, revealed: false, answer: undefined, quiz } });
	const corrected = session({ revision: 2, current: { ...start.current!, revealed: true, quiz: { ...quiz, selectedIndex: 0, correctIndex: 0, explanation: "Two pairs" } } });
	const controller = fixture({
		get: async () => start,
		act: async (_id, command) => {
			commands.push(command);
			if (commands.length === 1) throw new Error("offline");
			return corrected;
		},
	});
	await controller.load(start.id);
	for (const choice of [undefined, -1, 0.5, 2]) assert.equal(await controller.act("reveal", { choice }), null);
	assert.equal(commands.length, 0);
	const first = controller.act("reveal", { choice: 0 });
	assert.equal(await controller.act("reveal", { choice: 1 }), null);
	assert.equal(await first, null);
	assert.equal(await controller.act("reveal", { choice: 1 }), null);
	assert.equal(await controller.retry(), corrected);
	assert.equal(await controller.act("reveal", { choice: 1 }), null);
	assert.deepEqual(commands[0], { action: "reveal", expectedRevision: 1, requestId: "request-1", choice: 0 });
	assert.deepEqual(commands, [commands[0], commands[0]]);
	assert.equal(controller.getSnapshot().session?.counts.reviewed, 0);
});

test("numeric reveal validates the input and preserves its exact signed decimal across retries", async () => {
	const quiz = { kind: "numeric" as const, unit: "V", prompt: "Voltage?", hint: "Check polarity", choices: [] };
	const card = { ...session().current!, revealed: false, quiz };
	const commands: ShortReviewCommand[] = [];
	const controller = fixture({
		get: async () => session({ current: card }),
		act: async (_id, command) => {
			commands.push(command);
			if (commands.length === 1) throw new Error("offline");
			return session({ current: { ...card, revealed: true, quiz: { ...quiz, enteredValue: "-1,2", correctValue: "-1.2", isCorrect: true } } });
		},
	});
	await controller.load("review-fixture");
	for (const fields of [{}, { value: "V" }, { value: "1.2.3" }, { choice: 1 }, { value: "2", choice: 0 }]) {
		assert.equal(await controller.act("reveal", fields), null);
	}
	assert.equal(commands.length, 0);
	await controller.act("reveal", { value: "-1,2" });
	assert.equal(await controller.act("reveal", { value: "1" }), null);
	await controller.retry();
	assert.deepEqual(commands[0], { action: "reveal", expectedRevision: 1, requestId: "request-1", value: "-1,2" });
	assert.deepEqual(commands, [commands[0], commands[0]]);
	assert.equal(controller.getSnapshot().session?.counts.reviewed, 0);
});

test("an explanation accepts only a bare comparison command", async () => {
	const quiz = { kind: "explain" as const, prompt: "How?", hint: "Trace the circuit", choices: [] };
	const card = { ...session().current!, revealed: false, quiz };
	const commands: ShortReviewCommand[] = [];
	const controller = fixture({
		get: async () => session({ current: card }),
		act: async (_id, command) => { commands.push(command); return session(); },
	});
	await controller.load("review-fixture");
	assert.equal(await controller.act("reveal", { value: "1" }), null);
	assert.equal(await controller.act("reveal", { choice: 0 }), null);
	await controller.act("reveal");
	assert.deepEqual(commands, [{ action: "reveal", expectedRevision: 1, requestId: "request-1" }]);
});

test("late reads cannot replace a session changed by a newer command", async () => {
	const old = deferred<ShortReviewSession>();
	const controller = fixture({ get: () => old.promise, start: async () => session({ id: "new-session", revision: 3, current: null }) });
	const load = controller.load("old-session");
	await controller.start(5);
	old.resolve(session({ id: "old-session", revision: 1 })); await load;
	assert.equal(controller.getSnapshot().session?.id, "new-session");
	assert.equal(controller.getSnapshot().loading, false);
});

test("a response arriving after navigation cannot change the new page URL", async () => {
	const waiting = deferred<ShortReviewSession>();
	const changes: Array<string | null> = [];
	const api: ShortReviewApi = {
		readiness: async () => ({ duePropositions: 0, newAvailable: 0, nextDue: null }),
		list: async () => ({ items: [], total: 0, offset: 0, limit: 10 }),
		get: async () => session(), start: () => waiting.promise, act: async () => session(),
	};
	const controller = createShortReviewController({ api, onSessionChange: id => changes.push(id) });
	const start = controller.start(3);
	controller.deactivate();
	waiting.resolve(session({ current: null })); await start;
	assert.deepEqual(changes, []);
});

test("leaving during start pauses the accepted session without issuing another command", async () => {
	const waiting = deferred<ShortReviewSession>();
	const actions: Array<[string, boolean | undefined]> = [];
	const controller = fixture({
		start: () => waiting.promise,
		act: async (_id, command, options) => {
			actions.push([command.action, options?.keepalive]);
			return session({ status: "paused" });
		},
	});
	const start = controller.start(3);
	controller.requestHiddenPause();
	controller.deactivate();
	waiting.resolve(session({ current: null }));
	assert.equal((await start)?.status, "paused");
	assert.deepEqual(actions, [["pause", true]]);
});

test("history loads bounded older pages without losing resumable sessions or double dispatch", async () => {
	const older = deferred<{ items: ShortReviewSession[]; total: number; offset: number; limit: number }>();
	const offsets: number[] = [];
	const controller = fixture({ list: async options => {
		const offset = options?.offset ?? 0; offsets.push(offset);
		return offset === 0 ? { items: [session({ id: "recent", status: "completed" })], total: 2, offset: 0, limit: 10 } : older.promise;
	} });
	await controller.load();
	const first = controller.loadMore(), second = controller.loadMore();
	await second;
	assert.deepEqual(offsets, [0, 1]);
	older.resolve({ items: [session({ id: "older-paused", status: "paused" })], total: 2, offset: 1, limit: 10 }); await first;
	assert.deepEqual(controller.getSnapshot().sessions.map(item => item.id), ["recent", "older-paused"]);
	assert.equal(controller.getSnapshot().loadingMore, false);
});

test("an authentication failure clears previously visible review data", async () => {
	let expired = false;
	const controller = fixture({ readiness: async () => {
		if (expired) throw new StudyRequestError("auth_required", "fixture auth", 401);
		return { duePropositions: 1, newAvailable: 0, nextDue: null };
	} });
	await controller.load("review-fixture");
	assert.ok(controller.getSnapshot().session?.current);
	expired = true;
	await controller.refresh();
	assert.equal(controller.getSnapshot().session, null);
	assert.deepEqual(controller.getSnapshot().sessions, []);
	assert.equal(controller.getSnapshot().readiness, null);
	assert.equal(controller.getSnapshot().error?.status, 401);
});

test("hiding during an in-flight rating pauses only after its accepted revision", async () => {
	const grade = deferred<ShortReviewSession>();
	const calls: Array<{ command: ShortReviewCommand; keepalive?: boolean }> = [];
	const controller = fixture({ act: async (_id, command, options) => {
		calls.push({ command, keepalive: options?.keepalive });
		if (command.action === "rate") return grade.promise;
		return session({ status: "paused", revision: 9, current: null, pauseReason: "hidden" });
	} });
	await controller.load("review-fixture");
	const rating = controller.act("rate", { rating: 2 });
	controller.requestHiddenPause();
	assert.equal(calls.length, 1);
	grade.resolve(session({ revision: 8, current: null })); await rating;
	assert.equal(calls.length, 2);
	assert.equal(calls[1]!.command.action, "pause");
	assert.equal(calls[1]!.command.expectedRevision, 8);
	assert.equal(calls[1]!.keepalive, true);
	assert.equal(controller.getSnapshot().session?.status, "paused");
});

test("a saved pending rating is reconciled without sending another rating", async () => {
	const commands: ShortReviewCommand[] = [];
	const controller = fixture({
		get: async () => session({ status: "paused", revision: 4, pendingRating: { requestId: "native-pending", rating: 1, submittedAt: "2026-11-29T12:00:00Z", uncertain: true }, issue: { code: "rating-uncertain" } }),
		act: async (_id, command) => { commands.push(command); return session({ status: "paused", revision: 5, current: null }); },
	});
	await controller.load("review-fixture");
	await controller.act("reconcile");
	assert.equal(commands.length, 1);
	assert.equal(commands[0]!.action, "reconcile");
	assert.equal("rating" in commands[0]!, false);
	assert.equal(controller.getSnapshot().session?.status, "paused");
});

test("clock interpolation stops at the server lease and never changes a rating", () => {
	const start = Date.parse("2026-11-29T12:00:00Z");
	const value = session();
	assert.equal(remainingReviewMs(value, start, start + 5000), 295_000);
	assert.equal(remainingReviewMs(value, start, start + 3_600_000), 285_000);
	assert.equal(remainingReviewMs({ ...value, status: "paused" }, start, start + 3_600_000), 300_000);
	assert.equal(value.counts.reviewed, 0);
	assert.equal(reviewClock(0), "0:00");
	assert.equal(reviewClock(61_001), "1:02");
});
