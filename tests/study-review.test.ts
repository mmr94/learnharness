import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import type { ShortReviewCommand, ShortReviewSession } from "../src/core/study-review.ts";
import { createShortReviewService, ShortReviewError, SHORT_REVIEW_ACTIVITY_LEASE_MS } from "../src/server/study/review.ts";

const nativeError = (code: string) => Object.assign(new Error("Native review rejected."), { code });

function fixture(cards = 4) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-short-review-"));
	const directory = path.join(root, "reviews");
	let now = Date.UTC(2026, 10, 29, 12), serial = 0, calls = 0, applied = 0;
	let failure: "none" | "before" | "after" | "always" = "none";
	const tickets = new Map<string, number>(), receipts = new Map<string, { ticketId: string; rating: number }>();
	const available = Array.from({ length: cards }, (_, i) => i + 1);
	const flashcards = {
		async next(scope: unknown) {
			calls++;
			assert.ok(scope && typeof scope === "object");
			const card = available[0];
			if (!card) return { ticket: null, remaining: 0, nextDue: now + 60_000 };
			const ticketId = `ticket_${++serial}`; tickets.set(ticketId, card);
			return { ticket: { id: ticketId, propositionId: `proposition_${card}`, cueId: `cue_${card}`,
				question: `Question ${card}?`, propositionName: `Answer hint ${card}` }, remaining: available.length };
		},
		async reveal(ticketId: string) {
			if (!tickets.has(ticketId)) throw nativeError("FLASHCARDS_REVIEW_EXPIRED");
			return { answer: `Answer ${tickets.get(ticketId)}`, intervals: { 1: 60_000, 2: 120_000, 3: 86_400_000, 4: 172_800_000 } };
		},
		async rate(input: { ticketId: string; rating: 1 | 2 | 3 | 4; requestId: string }) {
			const receipt = receipts.get(input.requestId);
			if (receipt) { assert.equal(receipt.ticketId, input.ticketId); assert.equal(receipt.rating, input.rating); return { ok: true as const }; }
			if (failure === "before" || failure === "always") { if (failure === "before") failure = "none"; throw new Error("secret provider detail must never be returned"); }
			if (!tickets.has(input.ticketId)) throw nativeError("FLASHCARDS_REVIEW_EXPIRED");
			applied++; receipts.set(input.requestId, input); tickets.delete(input.ticketId); available.shift();
			if (failure === "after") { failure = "none"; throw new Error("Response was lost after native persistence."); }
			return { ok: true as const };
		},
	};
	const make = (runtimeId = "runtime_a") => createShortReviewService({ directory, flashcards, now: () => now, id: () => `presentation_${++serial}`, runtimeId });
	const service = make();
	let request = 0;
	const act = (state: ShortReviewSession, command: Omit<ShortReviewCommand, "requestId" | "expectedRevision"> & { rating?: 1 | 2 | 3 | 4; reason?: "user" | "hidden" }, target = service) => target.act(state.id,
		{ ...command, expectedRevision: state.revision, requestId: `request_${++request}` } as ShortReviewCommand);
	return {
		root, directory, service, make, act, flashcards,
		advance(ms: number) { now += ms; },
		clock: () => now,
		fail(mode: typeof failure) { failure = mode; },
		expire() { tickets.clear(); },
		get calls() { return calls; }, get applied() { return applied; },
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
