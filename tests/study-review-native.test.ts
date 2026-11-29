import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import type { StudyCheckpoint, StudySheet } from "../src/core/study.ts";
import type { ShortReviewCommand, ShortReviewService, ShortReviewSession } from "../src/core/study-review.ts";
import { createStudyCardImportService } from "../src/server/study/card-import.ts";
import { createFlashcardsAdapter, type FlashcardsPluginHost } from "../src/server/study/flashcards.ts";
import { createShortReviewService, ShortReviewError } from "../src/server/study/review.ts";

const require = createRequire(import.meta.url);
const { activate } = require("../plugins/flashcards/src/backend.cjs") as { activate(context: unknown): void };

/** A prepared sheet is a fixture, not a claimed model output or diagnosis. The
 * real card import, Flashcards store, FSRS, tickets and receipts all run here. */
function preparedSheet(): StudySheet {
	const at = "2026-11-29T12:00:00.000Z";
	return {
		id: "sheet_native_review", sheetId: "sheet_native_review", version: 1, revision: 1,
		checkpointId: "checkpoint_native_review", chatId: "chat_native_review", nodeId: "voltage",
		sourceDigest: "a".repeat(64), createdAt: at, updatedAt: at, origin: "generated",
		content: { title: "Voltage", objective: "Measure a voltage", essentialIdea: "Potential difference", method: "Compare two terminals",
			workedExample: "A battery", pitfalls: ["Confusing voltage and current"], recallQuestion: "What is voltage?", transferExercise: "Describe a measurement" },
		source: { schemaVersion: 1, chatId: "chat_native_review", nodeId: "voltage", nodeTitle: "Voltage", edges: [],
			sourceDigest: "a".repeat(64), capturedAt: at,
			evidence: [{ id: "evidence_native_voltage", kind: "explanation", messageId: "message_native_voltage", text: "Voltage is potential difference." }] },
		cardDrafts: [{ question: "What is voltage?", answer: "An electric potential difference.", evidenceIds: ["evidence_native_voltage"] }],
	};
}

function nativeFixture(t: TestContext) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-review-native-"));
	const nativeDirectory = path.join(home, "flashcards"), reviewsDirectory = path.join(home, "reviews");
	let handlers = new Map<string, (input?: unknown) => unknown>();
	let controller = new AbortController(), cleanups: Array<() => void> = [];
	const unexpected = () => { throw new Error("This review must never access a model."); };
	const dispose = () => { cleanups.splice(0).reverse().forEach(stop => stop()); controller.abort(); };
	const boot = () => {
		dispose(); handlers = new Map(); controller = new AbortController();
		activate({ dataDirectory: nativeDirectory, signal: controller.signal,
			learning: { graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }) },
			workers: { register: () => () => {}, list: () => [], start: unexpected, get: unexpected, wait: unexpected, subscribe: unexpected },
			inference: { catalog: unexpected }, events: { emit() {} },
			handle: (operation: string, handler: (input?: unknown) => unknown) => { handlers.set(operation, handler); },
			cleanup: (cleanup: () => void) => { cleanups.push(cleanup); },
		});
	};
	const host: FlashcardsPluginHost = { async call(plugin, operation, input) {
		assert.equal(plugin, "flashcards"); const handler = handlers.get(operation); assert.ok(handler, operation); return handler(input);
	} };
	const flashcards = createFlashcardsAdapter({ getHost: () => host });
	boot();
	t.after(() => { dispose(); fs.rmSync(home, { recursive: true, force: true }); });
	const sheet = preparedSheet();
	const study = {
		getSheet: (id: string) => id === sheet.id ? structuredClone(sheet) : null,
		getCheckpoint: (id: string): StudyCheckpoint | null => id === sheet.checkpointId
			? { id, revision: 2, status: "confirmed", source: structuredClone(sheet.source), proposedAt: sheet.createdAt, confirmedAt: sheet.createdAt } : null,
	};
	const cards = createStudyCardImportService({ directory: path.join(home, "links"), study, flashcards });
	const reviews = (runtimeId = "runtime_a", port = flashcards) => createShortReviewService({ directory: reviewsDirectory, flashcards: port, runtimeId });
	let commandSerial = 0;
	const act = (service: ShortReviewService, state: ShortReviewSession, action: "next" | "reveal" | "reconcile" | "finish" | "resume" | "rate", rating?: 1 | 2 | 3 | 4) => service.act(state.id,
		{ action, expectedRevision: state.revision, requestId: `native_command_${++commandSerial}`, ...(rating === undefined ? {} : { rating }) } as ShortReviewCommand);
	return { home, host, flashcards, cards, reviews, sheet, act, boot,
		disk: () => JSON.parse(fs.readFileSync(path.join(nativeDirectory, "flashcards.json"), "utf8")),
	};
}

test("an applied sheet imports real native manual IDs and can be reviewed within its exact card scope", async t => {
	const f = nativeFixture(t);
	const input = { sheetId: f.sheet.id, sheetVersion: f.sheet.version, expectedSheetRevision: f.sheet.revision, requestId: "sheet_import_native" };
	const imported = await f.cards.import(input); assert.equal(imported.status, "ready");
	const scope = await f.cards.reviewScope(f.sheet.id);
	assert.match(scope.propositionIds![0]!, /^manual:/, "the test must exercise native create-card IDs, not simplified fake IDs");
	const service = f.reviews();
	let state = await service.start({ budgetMinutes: 3, requestId: "scoped_review", sheetId: f.sheet.id, scope });
	state = await f.act(service, state, "next");
	assert.equal(state.current?.propositionId, imported.cards[0]!.propositionId); assert.equal(state.current?.question, "What is voltage?");
	assert.equal(Object.hasOwn(state.current!, "answer"), false);
	state = await f.act(service, state, "reveal"); assert.equal(state.current?.answer, "An electric potential difference.");
	state = await f.act(service, state, "rate", 3);
	assert.equal(state.counts.reviewed, 1); assert.equal(state.counts.good, 1);
	const scheduled = f.disk(); assert.equal(scheduled.reviews.length, 1);
	assert.equal(scheduled.propositions[imported.cards[0]!.propositionId].schedule.reps, 1);
	state = await f.act(service, state, "finish"); f.boot();
	assert.equal((await f.reviews("runtime_b").get(state.id)).counts.reviewed, 1);
	await f.cards.import(input);
	assert.deepEqual(f.disk(), scheduled, "replaying the sheet import never resets the accepted native review or its FSRS schedule");
});

test("an unscoped short review accepts a native manual card without weakening file/session IDs", async t => {
	const f = nativeFixture(t), deck = await f.flashcards.createDeck({ name: "Manual cards", requestId: "native_deck" });
	const card = await f.flashcards.createCard({ deckId: deck.deckId, name: "Recall", question: "A question", answer: "An answer", requestId: "native_card" });
	assert.match(card.propositionId, /^manual:/);
	const service = f.reviews(); let state = await service.start({ budgetMinutes: 5, requestId: "global_review" });
	state = await f.act(service, state, "next"); assert.equal(state.current?.propositionId, card.propositionId);
	state = await f.act(service, state, "reveal"); state = await f.act(service, state, "rate", 2);
	assert.equal(state.counts.hard, 1); assert.equal(f.disk().reviews.length, 1);
	await assert.rejects(service.get("manual:wrong-file-identity"), error => error instanceof ShortReviewError && error.code === "invalid-input");
	await assert.rejects(service.get("../outside"), error => error instanceof ShortReviewError && error.code === "invalid-input");
});

test("the real native grade receipt reconciles after a lost response and both service and plugin restart", async t => {
	const f = nativeFixture(t), deck = await f.flashcards.createDeck({ name: "Receipts", requestId: "native_deck" });
	await f.flashcards.createCard({ deckId: deck.deckId, name: "Recall", question: "Question", answer: "Answer", requestId: "native_card" });
	let lose = true;
	const lossy = createFlashcardsAdapter({ getHost: () => ({ async call(plugin, operation, input) {
		const result = await f.host.call(plugin, operation, input);
		if (operation === "rate-review" && lose) { lose = false; throw new Error("The response was lost after the native grade committed."); }
		return result;
	} }) });
	const service = f.reviews("runtime_a", lossy);
	let state = await service.start({ budgetMinutes: 5, requestId: "receipt_review", scope: { deckIds: [deck.deckId] } });
	state = await f.act(service, state, "next"); state = await f.act(service, state, "reveal"); state = await f.act(service, state, "rate", 3);
	assert.equal(state.pendingRating?.uncertain, true); assert.equal(state.counts.reviewed, 0); assert.equal(f.disk().reviews.length, 1);
	const committed = f.disk(); f.boot();
	const rebooted = f.reviews("runtime_b"); state = await rebooted.get(state.id); state = await f.act(rebooted, state, "reconcile");
	assert.equal(state.pendingRating, null); assert.equal(state.counts.reviewed, 1);
	assert.deepEqual(f.disk(), committed, "reconciliation reads the native durable receipt without applying a second grade");
});
