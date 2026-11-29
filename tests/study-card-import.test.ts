import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import type { StudyCheckpoint, StudySheet } from "../src/core/study.ts";
import { StudyCardImportError } from "../src/core/study-cards.ts";
import { createStudyCardImportService } from "../src/server/study/card-import.ts";
import { createFlashcardsAdapter, type FlashcardsPluginHost } from "../src/server/study/flashcards.ts";

const require = createRequire(import.meta.url);
const { activate } = require("../plugins/flashcards/src/backend.cjs") as { activate(context: unknown): void };
const at = "2026-11-29T15:00:00.000Z";

function practicalSheet(): StudySheet {
	return {
		id: "sheet_current", sheetId: "sheet_current", version: 1, revision: 1, checkpointId: "checkpoint_current",
		chatId: "chat_fixture", nodeId: "voltage", sourceDigest: "a".repeat(64), createdAt: at, updatedAt: at, origin: "generated",
		content: { title: "Voltage", objective: "Measure a voltage", essentialIdea: "Potential difference", method: "Compare two terminals", workedExample: "A battery", pitfalls: ["Confusing voltage and current"], recallQuestion: "What is voltage?", transferExercise: "Describe a measurement" },
		source: { schemaVersion: 1, chatId: "chat_fixture", nodeId: "voltage", nodeTitle: "Voltage", edges: [], sourceDigest: "a".repeat(64), capturedAt: at,
			evidence: [{ id: "evidence_voltage", kind: "explanation", messageId: "native_message", text: "Voltage is potential difference." }] },
		cardDrafts: [{ question: "What is voltage?", answer: "An electric potential difference.", evidenceIds: ["evidence_voltage"] }],
	};
}

/** Native Flashcards runs against its own private fixture. Inference is absent;
 * a provider lookup or generation call fails immediately. */
function fixture(t: TestContext) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sheet-card-import-"));
	const nativeDirectory = path.join(home, "native"), linkDirectory = path.join(home, "links");
	let sheet = practicalSheet(), enabled = true, calls = 0;
	let handlers = new Map<string, (input?: unknown) => unknown>();
	let controller = new AbortController(), cleanups: Array<() => void> = [];
	const unexpected = () => { throw new Error("Unexpected model access"); };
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
		assert.equal(plugin, "flashcards");
		if (!enabled) throw Object.assign(new Error("Disabled plugin"), { status: 409 });
		calls++;
		const handler = handlers.get(operation); assert.ok(handler); return handler(input);
	} };
	const flashcards = createFlashcardsAdapter({ getHost: () => host });
	const study = {
		getSheet: (id: string) => id === sheet.id ? structuredClone(sheet) : null,
		getCheckpoint: (id: string): StudyCheckpoint | null => id === sheet.checkpointId ? { id, revision: 2, status: "confirmed", source: structuredClone(sheet.source), proposedAt: at, confirmedAt: at } : null,
	};
	const service = (port = flashcards, directory = linkDirectory) => createStudyCardImportService({ directory, study, flashcards: port, now: () => new Date(at) });
	const importInput = (requestId = "import_first") => ({ sheetId: sheet.id, sheetVersion: sheet.version, expectedSheetRevision: sheet.revision, requestId });
	boot();
	t.after(() => { dispose(); fs.rmSync(home, { recursive: true, force: true }); });
	return { home, linkDirectory, flashcards, host, study, service, importInput, boot, calls: () => calls,
		setEnabled: (value: boolean) => { enabled = value; },
		getSheet: () => sheet, updateSheet: (update: (value: StudySheet) => void) => { update(sheet); },
		disk: () => JSON.parse(fs.readFileSync(path.join(nativeDirectory, "flashcards.json"), "utf8")),
	};
}

test("a practical sheet imports once through native receipts and retains FSRS across reload, edits and new versions", async t => {
	const f = fixture(t), service = f.service();
	assert.equal((await service.get("sheet_current")).status, "not_imported");
	assert.equal(f.calls(), 0, "reading an unimported sheet creates no deck or ticket");
	const imported = await service.import(f.importInput());
	assert.equal(imported.status, "ready"); assert.equal(imported.importedCards, 1); assert.equal(imported.canReview, true);
	const scope = await service.reviewScope("sheet_current");
	const next = await f.flashcards.next(scope); assert.ok(next.ticket);
	await f.flashcards.reveal(next.ticket.id);
	await f.flashcards.rate({ ticketId: next.ticket.id, rating: 3, requestId: "real_native_grade" });
	const scheduled = f.disk();
	f.boot();
	assert.equal((await f.service().import(f.importInput())).status, "ready");
	assert.deepEqual(f.disk(), scheduled, "replaying a completed import never edits the schedule or native history");
	f.updateSheet(sheet => {
		sheet.version++; sheet.revision++; sheet.content.title = "Edited sheet title";
		sheet.sourceDigest = "b".repeat(64); sheet.source.sourceDigest = sheet.sourceDigest;
		sheet.cardDrafts[0]!.question = "  What is voltage?  ";
		sheet.cardDrafts.push({ question: "How is voltage measured?", answer: "Across two terminals.", evidenceIds: ["evidence_voltage"] });
	});
	const second = await f.service().import(f.importInput("version_2"));
	assert.equal(second.status, "ready"); assert.equal(second.totalCards, 2); assert.equal(second.deckId, imported.deckId);
	const priorId = imported.cards[0]!.propositionId;
	assert.deepEqual(f.disk().propositions[priorId], scheduled.propositions[priorId]);
	assert.deepEqual(f.disk().reviews, scheduled.reviews);
	assert.equal(second.cards.find(card => card.propositionId === priorId)!.provenance.length, 2);
	assert.equal(f.disk().decks.length, 1, "renaming a sheet does not replay deck creation with a different payload");
});

test("a lost native response reconciles the persisted exact intent after service and plugin restart", async t => {
	const f = fixture(t);
	let lose = true;
	const lossy = createFlashcardsAdapter({ getHost: () => ({ async call(plugin, operation, input) {
		const result = await f.host.call(plugin, operation, input);
		if (operation === "create-card" && lose) { lose = false; throw new Error("Synthetic response lost after native commit"); }
		return result;
	} }) });
	const partial = await f.service(lossy).import(f.importInput());
	assert.equal(partial.status, "partial"); assert.equal(partial.importedCards, 0); assert.equal(partial.error?.code, "import_interrupted");
	const nativeCommitted = f.disk();
	f.boot();
	const resolved = await f.service().import(f.importInput());
	assert.equal(resolved.status, "ready"); assert.equal(resolved.importedCards, 1);
	assert.deepEqual(f.disk(), nativeCommitted, "receipt reconciliation creates no second proposition, cue or deck");
});

test("deleted native content stays deleted after replay and never broadens the review scope", async t => {
	const f = fixture(t), service = f.service();
	const first = await service.import(f.importInput()); assert.ok(first.deckId);
	await f.host.call("flashcards", "delete-content", { deckIds: [first.deckId], deleteEmptyDecks: true, revision: (await f.flashcards.getState()).revision, requestId: "delete_native" });
	const removed = f.disk(); f.boot();
	assert.equal((await f.service().get("sheet_current")).status, "deleted");
	assert.equal((await f.service().import(f.importInput())).status, "deleted");
	await assert.rejects(f.service().reviewScope("sheet_current"), error => error instanceof StudyCardImportError && error.code === "not_ready");
	assert.deepEqual(f.disk(), removed);
});

test("a lost deck response after its deletion does not resurrect the deck", async t => {
	const f = fixture(t);
	let lose = true;
	const lossy = createFlashcardsAdapter({ getHost: () => ({ async call(plugin, operation, input) {
		const result = await f.host.call(plugin, operation, input);
		if (operation === "create-deck" && lose) { lose = false; throw new Error("Lost deck receipt"); }
		return result;
	} }) });
	assert.equal((await f.service(lossy).import(f.importInput())).status, "partial");
	const deckId = (await f.flashcards.getState()).decks[0]!.id;
	await f.host.call("flashcards", "delete-content", { deckIds: [deckId], deleteEmptyDecks: true, revision: (await f.flashcards.getState()).revision, requestId: "delete_deck_before_receipt" });
	const committed = f.disk(); f.boot();
	assert.equal((await f.service().import(f.importInput())).status, "deleted");
	assert.deepEqual(f.disk(), committed);
});

test("changed content keeps old cards and provenance but the sheet scope selects only current cards", async t => {
	const f = fixture(t), initial = await f.service().import(f.importInput());
	const retained = initial.cards[0]!;
	f.updateSheet(sheet => { sheet.version++; sheet.revision++; sheet.cardDrafts = [{ question: "New method?", answer: "A different step.", evidenceIds: ["evidence_voltage"] }]; });
	const second = await f.service().import(f.importInput("new_content"));
	assert.equal(second.totalCards, 1); assert.equal(second.importedCards, 1); assert.equal(second.retainedCards, 1);
	const scope = await f.service().reviewScope("sheet_current");
	assert.equal(scope.propositionIds!.length, 1); assert.ok(!scope.propositionIds!.includes(retained.propositionId));
	assert.equal((await f.flashcards.getState()).propositions.length, 2);
	assert.equal(second.cards.find(card => card.propositionId === retained.propositionId)!.provenance[0]!.sheetVersion, 1);
});

test("learner edits in Flashcards remain authoritative and cannot be overwritten by an import replay", async t => {
	const f = fixture(t), first = await f.service().import(f.importInput()), card = first.cards[0]!;
	const proposition = (await f.flashcards.getState()).propositions.find(item => item.id === card.propositionId)!;
	await f.host.call("flashcards", "save-cue", { propositionId: card.propositionId, cueId: card.cueId,
		question: "My own wording", answer: "My own answer", version: proposition.version });
	const edited = f.disk();
	const replayed = await f.service().import(f.importInput());
	assert.equal(replayed.status, "ready"); assert.equal(replayed.cards[0]!.modifiedInFlashcards, true);
	assert.deepEqual(f.disk(), edited);
});

test("an import request ID cannot be reused for another applied sheet version", async t => {
	const f = fixture(t); await f.service().import(f.importInput());
	const nativeCalls = f.calls();
	f.updateSheet(sheet => { sheet.version++; sheet.revision++; });
	await assert.rejects(f.service().import(f.importInput()), error => error instanceof StudyCardImportError && error.code === "conflict");
	assert.equal(f.calls(), nativeCalls);
});

test("disabled Flashcards is blocked without mutations; uncertain partial work resumes after enabling", async t => {
	const f = fixture(t); f.setEnabled(false);
	const blocked = await f.service().import(f.importInput());
	assert.equal(blocked.status, "blocked"); assert.equal(blocked.error?.code, "flashcards_unavailable");
	assert.equal(f.calls(), 0);
	f.setEnabled(true);
	assert.equal((await f.service().import(f.importInput())).status, "ready");
});

test("stale revisions, unconfirmed sources, unsafe identities and foreign evidence fail before native mutations", async t => {
	const f = fixture(t);
	await assert.rejects(f.service().import({ ...f.importInput(), expectedSheetRevision: 2 }), error => error instanceof StudyCardImportError && error.code === "conflict");
	await assert.rejects(f.service().get("../other"), error => error instanceof StudyCardImportError && error.code === "invalid_input");
	const noCheckpoint = createStudyCardImportService({ directory: f.linkDirectory, study: { ...f.study, getCheckpoint: () => null }, flashcards: f.flashcards });
	await assert.rejects(noCheckpoint.import(f.importInput()), error => error instanceof StudyCardImportError && error.code === "not_ready");
	f.updateSheet(sheet => { sheet.cardDrafts[0]!.evidenceIds = ["another_account_source"]; });
	await assert.rejects(f.service().import(f.importInput()), error => error instanceof StudyCardImportError && error.code === "not_ready");
	assert.equal(f.calls(), 0);
});

test("a source edit during an asynchronous native operation cannot mark the new version imported", async t => {
	const f = fixture(t);
	let mutate = true;
	const race = createFlashcardsAdapter({ getHost: () => ({ async call(plugin, operation, input) {
		const result = await f.host.call(plugin, operation, input);
		if (operation === "create-card" && mutate) { mutate = false; f.updateSheet(sheet => { sheet.version++; sheet.revision++; }); }
		return result;
	} }) });
	const result = await f.service(race).import(f.importInput());
	assert.equal(result.status, "stale"); assert.equal(result.canReview, false);
	assert.equal((await f.service().get("sheet_current")).status, "not_imported");
	assert.equal((await f.service().import(f.importInput("latest_version"))).status, "ready");
	assert.equal((await f.flashcards.getState()).propositions.length, 1);
});

test("same-directory service instances serialize imports, and distinct profiles never share links", async t => {
	const a = fixture(t), b = fixture(t);
	const results = await Promise.all([a.service().import(a.importInput("one")), a.service().import(a.importInput("two"))]);
	assert.equal(results[0]!.deckId, results[1]!.deckId);
	assert.equal((await a.flashcards.getState()).propositions.length, 1);
	const other = await b.service().import(b.importInput("one"));
	assert.notEqual(other.deckId, results[0]!.deckId); assert.notEqual(other.cards[0]!.propositionId, results[0]!.cards[0]!.propositionId);
});

test("corrupt and symlinked ledgers are rejected without replacement; successful links are private", async t => {
	const f = fixture(t); await f.service().import(f.importInput());
	const file = path.join(f.linkDirectory, "sheet_current.json");
	assert.equal(fs.statSync(f.linkDirectory).mode & 0o777, 0o700); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
	fs.writeFileSync(file, "corrupt-private-record");
	await assert.rejects(f.service().get("sheet_current"), error => error instanceof StudyCardImportError && error.code === "storage_unavailable");
	assert.equal(fs.readFileSync(file, "utf8"), "corrupt-private-record");
	fs.unlinkSync(file);
	const privateTarget = path.join(f.home, "other-private.json"); fs.writeFileSync(privateTarget, "unrelated"); fs.symlinkSync(privateTarget, file);
	await assert.rejects(f.service().import(f.importInput()), error => error instanceof StudyCardImportError && error.code === "storage_unavailable");
	assert.equal(fs.readFileSync(privateTarget, "utf8"), "unrelated");
});

test("different code indentation remains distinct, while repeated identical drafts are imported once", async t => {
	const f = fixture(t);
	f.updateSheet(sheet => { sheet.cardDrafts = [
		{ question: "Explain this code", answer: "```python\nif ready:\n    run()\n```", evidenceIds: ["evidence_voltage"] },
		{ question: "Explain this code", answer: "```python\nif ready:\nrun()\n```", evidenceIds: ["evidence_voltage"] },
		{ question: "Explain this code", answer: "```python\nif ready:\n    run()\n```", evidenceIds: ["evidence_voltage"] },
		{ question: "Explain indentation", answer: "    return 1", evidenceIds: ["evidence_voltage"] },
		{ question: "Explain indentation", answer: "return 1", evidenceIds: ["evidence_voltage"] },
	]; });
	const result = await f.service().import(f.importInput());
	assert.equal(result.totalCards, 4); assert.equal(result.importedCards, 4);
	assert.equal((await f.flashcards.getState()).propositions.length, 4);
});
