import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { createFlashcardsAdapter, classifyFlashcardsReviewError, type FlashcardsPluginHost } from "../src/server/study/flashcards.ts";

const require = createRequire(import.meta.url);
const { activate } = require("../plugins/flashcards/src/backend.cjs") as { activate(context: unknown): void };

/** The real native backend, with only the worker/inference capabilities stubbed.
 * Any attempt to generate content or inspect a provider fails the test. */
function fixture(t: TestContext) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-flashcards-"));
	let handlers = new Map<string, (input?: unknown) => unknown>();
	let controller = new AbortController();
	let cleanups: (() => void)[] = [];
	let enabled = true;
	let calls = 0;
	const unavailable = () => { throw new Error("Unexpected model operation in review fixture"); };
	const dispose = () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); controller.abort(); };
	const boot = () => {
		dispose(); controller = new AbortController(); handlers = new Map(); cleanups = [];
		activate({ dataDirectory: directory, signal: controller.signal,
			learning: { graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }) },
			workers: { register: () => () => {}, list: () => [], start: unavailable, get: unavailable, wait: unavailable, subscribe: unavailable },
			inference: { catalog: unavailable }, events: { emit() {} },
			handle: (name: string, handler: (input?: unknown) => unknown) => { handlers.set(name, handler); },
			cleanup: (cleanup: () => void) => { cleanups.push(cleanup); },
		});
	};
	const host: FlashcardsPluginHost = { async call(id, operation, input) {
		assert.equal(id, "flashcards"); calls++;
		if (!enabled) throw Object.assign(new Error("Plugin is disabled or unavailable"), { status: 409 });
		const handler = handlers.get(operation); assert.ok(handler, `Unknown native operation ${operation}`);
		return handler(input);
	} };
	const adapter = createFlashcardsAdapter({ getHost: () => host });
	boot();
	t.after(() => { dispose(); fs.rmSync(directory, { recursive: true, force: true }); });
	return { adapter, host, boot, disable: () => { enabled = false; }, calls: () => calls,
		disk: () => JSON.parse(fs.readFileSync(path.join(directory, "flashcards.json"), "utf8")),
	};
}

test("study adapter uses the native backend for replay-safe deck/card creation and isolates both profile and object ownership", async t => {
	const a = fixture(t), b = fixture(t);
	const input = { name: "Checkpoint", requestId: "same-deck-intent" };
	const deckA = await a.adapter.createDeck(input), deckB = await b.adapter.createDeck(input);
	assert.notEqual(deckA.deckId, deckB.deckId, "identical request IDs belong to their own profile");
	const card = { deckId: deckA.deckId, name: "Voltage", question: "What is measured?", answer: "Potential difference", requestId: "same-card-intent" };
	const created = await a.adapter.createCard(card);
	assert.equal((await a.adapter.createDeck(input)).deckId, deckA.deckId);
	assert.equal((await a.adapter.createCard(card)).propositionId, created.propositionId);
	assert.equal((await b.adapter.getState()).propositions.length, 0);
	const state = await a.adapter.getState();
	state.propositions[0]!.schedule.reps = 999;
	state.decks[0]!.propositionIds.length = 0;
	assert.equal((await a.adapter.getState()).propositions[0]!.schedule.reps, 0);
	assert.equal((await a.adapter.getState()).decks[0]!.propositionIds.length, 1);
	assert.deepEqual(await a.adapter.readiness(), { duePropositions: 0, newAvailable: 1, nextDue: null });
	assert.deepEqual(await a.adapter.readiness({}, true), { duePropositions: 0, newAvailable: 1, nextDue: null, concept: "Voltage" });
	assert.equal((await b.adapter.readiness({}, true)).concept, undefined);
});

test("quiz sources are private to the selected profile and bound to the exact native ticket content", async t => {
	const a = fixture(t), b = fixture(t);
	const card = { notion: "Circuit", question: "Unité de  résistance ?", answer: "Ohm (Ω)" };
	await a.host.call("flashcards", "import-automatic-card", { ...card, id: "one", chatId: "private", messageId: "private" });
	const { ticket } = await a.adapter.next();
	assert.ok(ticket?.contentHash);
	assert.deepEqual(await a.adapter.previewQuizSources(), [{ ...card, contentHash: ticket.contentHash, level: "apply" }]);
	assert.deepEqual(await a.adapter.previewQuizSources({ cueIds: [] }), []);
	assert.deepEqual(await b.adapter.previewQuizSources(), []);
	const source = { ...card, contentHash: ticket.contentHash };
	for (const entry of [source, ...["reinforce", "apply", "challenge"].map(level => ({ ...source, level }))]) {
		const adapter = createFlashcardsAdapter({ getHost: () => ({ call: async () => [{ ...entry, reviews: ["private"] }] }) });
		assert.deepEqual(await adapter.previewQuizSources(), [entry]);
	}
	for (const value of [null, {}, [null], Array(4).fill(source), [{ ...source, notion: " " }], [{ ...source, answer: "Edited" }],
		[{ ...source, level: "easy" }], [{ ...source, level: null }], [{ ...source, level: 2 }],
		[{ ...source, question: 1 }], [{ ...source, contentHash: "a".repeat(64) }]]) {
		const adapter = createFlashcardsAdapter({ getHost: () => ({ call: async () => value }) });
		await assert.rejects(adapter.previewQuizSources(), /invalid quiz sources/);
	}
});

test("review tickets request and validate optional native content hashes without forwarding the answer", async t => {
	const f = fixture(t), { deckId } = await f.adapter.createDeck({ name: "Recall", requestId: "deck" });
	await f.adapter.createCard({ deckId, name: "Fact", question: "Question", answer: "Answer", requestId: "card" });
	const { ticket } = await f.adapter.next();
	assert.ok(ticket?.contentHash);
	assert.match(ticket.contentHash, /^[a-f0-9]{64}$/);
	const legacy = { id: ticket.id, propositionId: ticket.propositionId, cueId: ticket.cueId, question: "Question", propositionName: "Fact" };
	const next = (extra: Record<string, unknown>) => createFlashcardsAdapter({ getHost: () => ({
		call: async () => ({ ticket: { ...legacy, ...extra }, remaining: 1 }),
	}) }).next();
	assert.deepEqual(await next({ answer: "Answer" }), { ticket: legacy, remaining: 1 });
	for (const contentHash of [null, 1, "", "a".repeat(63), "b".repeat(65), "g".repeat(64), "A".repeat(64)]) {
		await assert.rejects(next({ contentHash }), /invalid review ticket/);
	}
});

test("a lost rating response is never retried implicitly and the same durable request reconciles after native restart", async t => {
	const f = fixture(t), { deckId } = await f.adapter.createDeck({ name: "Recall", requestId: "deck" });
	await f.adapter.createCard({ deckId, name: "Fact", question: "Question", answer: "Answer", requestId: "card" });
	const next = await f.adapter.next({ deckIds: [deckId] }); assert.ok(next.ticket);
	assert.equal((await f.adapter.reveal(next.ticket.id)).answer, "Answer");
	const input = { ticketId: next.ticket.id, rating: 3 as const, requestId: "durable-grade", quizCorrect: true };
	let ratingCalls = 0;
	const lostResponse = createFlashcardsAdapter({ getHost: () => ({ async call(id, operation, value) {
		const result = await f.host.call(id, operation, value);
		if (operation === "rate-review" && ++ratingCalls === 1) throw new Error("Synthetic connection lost after commit");
		return result;
	} }) });
	await assert.rejects(lostResponse.rate(input), /connection lost/);
	assert.equal(ratingCalls, 1); assert.equal(f.disk().reviews.length, 1);
	assert.equal(f.disk().reviews[0].quizCorrect, true);
	const committed = f.disk(); f.boot();
	assert.deepEqual(await lostResponse.rate(input), { ok: true });
	assert.deepEqual(f.disk(), committed, "receipt is resolved before checking the discarded in-memory ticket");
	await assert.rejects(f.adapter.rate({ ...input, requestId: "different-intent" }), error => classifyFlashcardsReviewError(error) === "expired");
});

test("disabled or malformed review sources fail explicitly instead of masquerading as an empty queue", async t => {
	const f = fixture(t); assert.equal((await f.adapter.readiness()).duePropositions, 0);
	f.disable();
	await assert.rejects(f.adapter.readiness(), error => (error as { status?: number }).status === 409 && classifyFlashcardsReviewError(error) === null);
	for (const value of [null, {}, { duePropositions: -1, newAvailable: 0, nextDue: null }, { duePropositions: 0, newAvailable: 0.5, nextDue: null }, { duePropositions: 0, newAvailable: 0, nextDue: "tomorrow" }]) {
		const adapter = createFlashcardsAdapter({ getHost: () => ({ call: async () => value }) });
		await assert.rejects(adapter.readiness(), /invalid review readiness/);
	}
	assert.equal(classifyFlashcardsReviewError(new Error("This review expired. Load the next card.")), null, "legacy error text is not authoritative receipt evidence");
});

test("a changed or deleted native target is distinguishable from uncertain transport failure without applying a grade", async t => {
	const f = fixture(t), { deckId } = await f.adapter.createDeck({ name: "Recall", requestId: "deck" });
	const created = await f.adapter.createCard({ deckId, name: "Fact", question: "Question", answer: "Answer", requestId: "card" });
	const first = await f.adapter.next(); assert.ok(first.ticket); await f.adapter.reveal(first.ticket.id);
	const p = (await f.adapter.getState()).propositions[0]!;
	await f.host.call("flashcards", "save-cue", { propositionId: p.id, cueId: created.cueId, question: "Edited question", answer: "Edited answer", version: p.version });
	await assert.rejects(f.adapter.rate({ ticketId: first.ticket.id, rating: 3, requestId: "unaccepted-changed" }), error => classifyFlashcardsReviewError(error) === "changed");
	const second = await f.adapter.next(); assert.ok(second.ticket); await f.adapter.reveal(second.ticket.id);
	const current = (await f.adapter.getState()).propositions[0]!;
	await f.host.call("flashcards", "delete-cue", { propositionId: current.id, cueId: created.cueId, version: current.version });
	await assert.rejects(f.adapter.rate({ ticketId: second.ticket.id, rating: 3, requestId: "unaccepted-deleted" }), error => classifyFlashcardsReviewError(error) === "unavailable");
	assert.equal(f.disk().reviews.length, 0);
});

test("queued calls retain the selection at invocation, and readiness does not disturb a revealed ticket or its schedule", async t => {
	const f = fixture(t), { deckId } = await f.adapter.createDeck({ name: "Recall", requestId: "deck" });
	await f.adapter.createCard({ deckId, name: "Fact", question: "Question", answer: "Answer", requestId: "card" });
	let resolve!: (host: FlashcardsPluginHost) => void;
	const pendingHost = new Promise<FlashcardsPluginHost>(done => { resolve = done; });
	const queued = createFlashcardsAdapter({ getHost: () => pendingHost }), scope = { deckIds: [deckId] };
	const operation = queued.next(scope); scope.deckIds.length = 0; resolve(f.host);
	const next = await operation; assert.ok(next.ticket);
	await queued.reveal(next.ticket.id);
	const before = f.disk();
	await queued.readiness(); await queued.readiness(); assert.deepEqual(f.disk(), before);
	await queued.rate({ ticketId: next.ticket.id, rating: 1, requestId: "one-grade" });
	assert.equal(f.disk().reviews.length, 1); assert.equal(f.disk().propositions[next.ticket.propositionId].schedule.reps, 1);
});
