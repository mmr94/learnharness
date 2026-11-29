import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createStudyStore, STUDY_MAX_FILE_BYTES, validateStudySheetContent } from "../src/store/study.ts";
import { StudyDomainError, type StudyGeneratedSheet, type StudySourceSnapshot, type StudyStore } from "../src/core/study.ts";

const timestamp = "2026-11-29T12:00:00.000Z";
function source(overrides: Partial<StudySourceSnapshot> = {}): StudySourceSnapshot {
	return { schemaVersion: 1, chatId: "chat_fixture", nodeId: "voltage", nodeTitle: "Tension", edges: [],
		sourceDigest: "a".repeat(64), capturedAt: timestamp,
		evidence: [{ id: "evidence_one", kind: "explanation", messageId: "message_native", text: "Une tension est une différence de potentiel." }], ...overrides };
}
function generated(overrides: Partial<StudyGeneratedSheet> = {}): StudyGeneratedSheet {
	return { title: "Review", objective: "Comprendre la tension", essentialIdea: "Différence de potentiel", method: "Choisir deux points.",
		workedExample: "Une pile de 9 V.", pitfalls: ["Confondre tension et courant."], recallQuestion: "Que compare une tension ?", transferExercise: "Mesurer une autre pile.",
		cards: [{ question: "Que mesure une tension ?", answer: "Une différence de potentiel.", evidenceIds: ["evidence_one"] }], ...overrides };
}
function fixture(run: (store: StudyStore, directory: string) => void) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-store-"));
	try { run(createStudyStore({ directory, now: () => new Date(timestamp) }), directory); }
	finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
function confirmed(store: StudyStore, value = source()) {
	const checkpoint = store.proposeCheckpoint(value);
	return store.confirmCheckpoint({ id: checkpoint.id, expectedRevision: checkpoint.revision });
}
function accept(store: StudyStore, attemptId = "attempt_one", options: { expectedSheetRevision?: number | null; regenerate?: boolean } = {}) {
	const checkpoint = confirmed(store);
	return store.acceptGeneration({ checkpointId: checkpoint.id, sourceDigest: checkpoint.source.sourceDigest, sourceRevision: checkpoint.revision,
		expectedSheetRevision: options.expectedSheetRevision ?? null, attemptId, purpose: "manual", regenerate: options.regenerate }).generation;
}
function firstSheet(store: StudyStore) {
	const generation = accept(store);
	return store.commitGeneratedSheet({ generationId: generation.id, result: generated(), currentSourceDigest: source().sourceDigest }).sheet!;
}
function errorCode(code: StudyDomainError["code"]) { return (error: unknown) => error instanceof StudyDomainError && error.code === code; }

describe("practical sheet private store", () => {
	it("starts without automation and creates only its private files", () => fixture((store, directory) => {
		assert.deepEqual(store.getPreferences(), { revision: 1, automaticGeneration: false });
		assert.deepEqual(fs.readdirSync(directory), []);
		store.proposeCheckpoint(source());
		assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
		assert.equal(fs.statSync(path.join(directory, "state.json")).mode & 0o777, 0o600);
		assert.deepEqual(fs.readdirSync(directory), ["state.json"]);
	}));
	it("retains literal titles and evidence, independent of UI locale", () => fixture(store => {
		const checkpoint = store.proposeCheckpoint(source({ nodeTitle: "Save", evidence: [{ id: "evidence_one", kind: "explanation", messageId: "m_1", text: "Review `const Save = 1`" }] }));
		assert.equal(store.getCheckpoint(checkpoint.id)?.source.nodeTitle, "Save");
		assert.equal(store.getCheckpoint(checkpoint.id)?.source.evidence[0]?.text, "Review `const Save = 1`");
		checkpoint.source.evidence[0]!.text = "outside mutation";
		assert.equal(store.getCheckpoint(checkpoint.id)?.source.evidence[0]?.text, "Review `const Save = 1`");
	}));
	it("deduplicates the same native source without treating it as confirmed", () => fixture(store => {
		const first = store.proposeCheckpoint(source()), second = store.proposeCheckpoint(source({ capturedAt: "2026-11-29T13:00:00.000Z" }));
		assert.equal(first.id, second.id); assert.equal(second.status, "proposed");
		assert.equal(store.listCheckpoints().total, 1);
		assert.throws(() => store.acceptGeneration({ checkpointId: first.id, sourceDigest: first.source.sourceDigest, sourceRevision: 1, expectedSheetRevision: null, attemptId: "a1", purpose: "manual" }), errorCode("conflict"));
	}));
	it("confirms and edits preferences with optimistic concurrency", () => fixture(store => {
		const checkpoint = store.proposeCheckpoint(source());
		assert.equal(store.confirmCheckpoint({ id: checkpoint.id, expectedRevision: 1 }).revision, 2);
		assert.throws(() => store.confirmCheckpoint({ id: checkpoint.id, expectedRevision: 1 }), errorCode("conflict"));
		assert.equal(store.updatePreferences({ expectedRevision: 1, automaticGeneration: true }).revision, 2);
		assert.throws(() => store.updatePreferences({ expectedRevision: 1, automaticGeneration: false }), errorCode("conflict"));
		assert.equal(store.getPreferences().automaticGeneration, true);
	}));
	it("generation acceptance is durable and replayed without another job", () => fixture((store, directory) => {
		const first = accept(store), second = accept(store);
		assert.equal(second.id, first.id);
		assert.equal(store.listGenerations().total, 1);
		const reopened = createStudyStore({ directory });
		assert.equal(reopened.getGeneration(first.id)?.state, "queued");
		assert.equal(reopened.getGeneration(first.id)?.purpose, "manual");
	}));
	it("rejects reuse of an acceptance identity for another source", () => fixture(store => {
		accept(store);
		const checkpoint = confirmed(store, source({ sourceDigest: "b".repeat(64) }));
		assert.throws(() => store.acceptGeneration({ checkpointId: checkpoint.id, sourceDigest: checkpoint.source.sourceDigest, sourceRevision: checkpoint.revision, expectedSheetRevision: null, attemptId: "attempt_one", purpose: "manual" }), errorCode("conflict"));
	}));
	it("applies a structured result once and retains its original receipt after a later manual edit", () => fixture(store => {
		const generation = accept(store);
		const result = store.commitGeneratedSheet({ generationId: generation.id, result: generated(), currentSourceDigest: source().sourceDigest, taskId: "task_native" });
		assert.equal(result.applied, true); assert.equal(result.sheet?.version, 1);
		const sheet = result.sheet!;
		store.editSheet({ id: sheet.id, expectedRevision: 1, content: { ...sheet.content, title: "My literal title" } });
		const retry = store.commitGeneratedSheet({ generationId: generation.id, result: generated(), currentSourceDigest: source().sourceDigest, taskId: "task_native" });
		assert.equal(retry.generation.appliedSheetVersion, 1);
		assert.equal(retry.sheet?.content.title, "My literal title");
		assert.equal(store.getSheetHistory(sheet.id).total, 2);
		assert.throws(() => store.commitGeneratedSheet({ generationId: generation.id, result: generated({ title: "different result" }), currentSourceDigest: source().sourceDigest }), errorCode("conflict"));
	}));
	it("never accepts a card whose provenance belongs to another source", () => fixture(store => {
		const generation = accept(store);
		assert.throws(() => store.commitGeneratedSheet({ generationId: generation.id, result: generated({ cards: [{ question: "Q?", answer: "A", evidenceIds: ["other_evidence"] }] }), currentSourceDigest: source().sourceDigest }), errorCode("invalid_input"));
		assert.equal(store.listSheets().total, 0); assert.equal(store.getGeneration(generation.id)?.state, "queued");
	}));
	it("preserves generated output when its native source disappeared or changed", () => fixture(store => {
		const generation = accept(store);
		const result = store.commitGeneratedSheet({ generationId: generation.id, result: generated(), currentSourceDigest: null });
		assert.equal(result.applied, false); assert.equal(result.conflict, "source_changed");
		assert.equal(result.generation.state, "ready"); assert.equal(result.generation.result?.title, "Review");
		assert.equal(store.listSheets().total, 0);
	}));
	it("a late regeneration cannot overwrite a manual edit made while it ran", () => fixture(store => {
		const original = firstSheet(store), generation = accept(store, "attempt_second", { expectedSheetRevision: original.revision, regenerate: true });
		store.editSheet({ id: original.id, expectedRevision: original.revision, content: { ...original.content, method: "My own method" } });
		const result = store.commitGeneratedSheet({ generationId: generation.id, result: generated({ method: "model replacement" }), currentSourceDigest: source().sourceDigest });
		assert.equal(result.applied, false); assert.equal(result.conflict, "sheet_changed");
		assert.equal(store.getSheet(original.id)?.content.method, "My own method");
		assert.equal(store.getGeneration(generation.id)?.result?.method, "model replacement");
	}));
	it("automation does not replace a pre-existing manual edit", () => fixture(store => {
		const original = firstSheet(store), edited = store.editSheet({ id: original.id, expectedRevision: original.revision, content: { ...original.content, method: "personal" } });
		const checkpoint = confirmed(store, source({ sourceDigest: "b".repeat(64) }));
		const accepted = store.acceptGeneration({ checkpointId: checkpoint.id, sourceDigest: checkpoint.source.sourceDigest, sourceRevision: checkpoint.revision,
			expectedSheetRevision: edited.revision, attemptId: "automatic_attempt", purpose: "automatic" });
		assert.equal(accepted.generation.state, "blocked"); assert.equal(accepted.generation.error?.code, "manual_edit");
		assert.throws(() => store.acceptGeneration({ checkpointId: checkpoint.id, sourceDigest: checkpoint.source.sourceDigest, sourceRevision: checkpoint.revision,
			expectedSheetRevision: edited.revision, attemptId: "automatic_forced", purpose: "automatic", replaceEdited: true }), errorCode("invalid_input"));
	}));
	it("newer source versions keep the same sheet identity and historical sources", () => fixture(store => {
		const original = firstSheet(store), nextSource = source({ sourceDigest: "b".repeat(64), evidence: [{ id: "evidence_new", kind: "explanation", messageId: "m_new", text: "A later explanation" }] });
		const checkpoint = confirmed(store, nextSource);
		const { generation } = store.acceptGeneration({ checkpointId: checkpoint.id, sourceDigest: nextSource.sourceDigest, sourceRevision: checkpoint.revision, expectedSheetRevision: original.revision, attemptId: "next_source", purpose: "manual" });
		const newer = store.commitGeneratedSheet({ generationId: generation.id, result: generated({ cards: [] }), currentSourceDigest: nextSource.sourceDigest }).sheet!;
		assert.equal(newer.id, original.id); assert.equal(newer.version, 2); assert.equal(newer.source.evidence[0]?.text, "A later explanation");
		assert.equal(store.getCheckpoint(original.checkpointId)?.source.evidence[0]?.text, source().evidence[0]?.text);
	}));
	it("archive is reversible and never deletes the sheet or its history", () => fixture(store => {
		const sheet = firstSheet(store), archived = store.archiveSheet({ id: sheet.id, expectedRevision: sheet.revision, archived: true });
		assert.equal(store.listSheets().total, 0); assert.equal(store.listSheets({ archived: true }).total, 1);
		assert.throws(() => store.editSheet({ id: sheet.id, expectedRevision: archived.revision, content: sheet.content }), errorCode("conflict"));
		const restored = store.archiveSheet({ id: sheet.id, expectedRevision: archived.revision, archived: false });
		assert.equal(restored.archivedAt, undefined); assert.equal(store.listSheets().total, 1); assert.equal(store.getSheetHistory(sheet.id).total, 1);
	}));
	it("failed, cancelled and interrupted attempts cannot be resumed implicitly", () => fixture(store => {
		const generation = accept(store);
		store.updateGeneration({ id: generation.id, state: "running", taskId: "native_task" });
		store.updateGeneration({ id: generation.id, state: "interrupted", error: { code: "interrupted", message: "Interrupted" } });
		assert.throws(() => store.updateGeneration({ id: generation.id, state: "running" }), errorCode("conflict"));
		assert.equal(accept(store).state, "interrupted");
		assert.notEqual(accept(store, "explicit_retry").id, generation.id);
	}));
	it("filters and paginates without exposing mutable references", () => fixture(store => {
		for (let index = 0; index < 4; index++) store.proposeCheckpoint(source({ nodeId: `node_${index}`, nodeTitle: index === 2 ? "Résumé français" : `Node ${index}`, sourceDigest: String(index).repeat(64) }));
		assert.equal(store.listCheckpoints({ search: "français" }).items[0]?.source.nodeId, "node_2");
		assert.equal(store.listCheckpoints({ offset: 2, limit: 2 }).items.length, 2);
		assert.equal(store.listCheckpoints({ offset: 99, limit: 2 }).total, 4);
		assert.throws(() => store.listCheckpoints({ limit: 1_000 }), errorCode("invalid_input"));
	}));
	it("enforces shared field limits and reports invalid fields without trimming text", () => {
		const { cards: _cards, ...content } = generated();
		assert.equal(validateStudySheetContent({ ...content, title: "  Save  ", pitfalls: [] }).title, "  Save  ");
		assert.throws(() => validateStudySheetContent({ ...content, title: "   " }), error => error instanceof StudyDomainError && error.fields?.title === "Invalid value");
		assert.throws(() => validateStudySheetContent({ ...content, title: "x".repeat(501) }), errorCode("invalid_input"));
	});
	it("refuses corrupt or future storage and preserves its exact bytes", () => fixture((store, directory) => {
		const file = path.join(directory, "state.json"), bytes = '{"schemaVersion":900,"private":"original"}';
		fs.writeFileSync(file, bytes, { mode: 0o600 });
		assert.throws(() => store.getPreferences(), errorCode("storage_unavailable"));
		assert.throws(() => store.proposeCheckpoint(source()), errorCode("storage_unavailable"));
		assert.equal(fs.readFileSync(file, "utf8"), bytes);
	}));
	it("refuses oversized storage before parsing it", () => fixture((store, directory) => {
		const file = path.join(directory, "state.json"); fs.writeFileSync(file, Buffer.alloc(STUDY_MAX_FILE_BYTES + 1, 32));
		assert.throws(() => store.getPreferences(), errorCode("storage_unavailable"));
		assert.equal(fs.statSync(file).size, STUDY_MAX_FILE_BYTES + 1);
	}));
	it("does not follow a ledger symlink or accept path-shaped record identities", () => fixture((store, directory) => {
		const target = path.join(directory, "unrelated.json"); fs.writeFileSync(target, "private sentinel");
		fs.symlinkSync(target, path.join(directory, "state.json"));
		assert.throws(() => store.getPreferences(), errorCode("storage_unavailable"));
		assert.throws(() => store.proposeCheckpoint(source()), errorCode("storage_unavailable"));
		assert.throws(() => store.getSheet("../../unrelated"), errorCode("invalid_input"));
		assert.equal(fs.readFileSync(target, "utf8"), "private sentinel");
	}));
	it("refuses public permissions and hard links instead of reading an exposed private ledger", () => fixture((store, directory) => {
		store.proposeCheckpoint(source());
		const file = path.join(directory, "state.json"), original = fs.readFileSync(file, "utf8");
		fs.chmodSync(file, 0o644);
		assert.throws(() => store.getPreferences(), errorCode("storage_unavailable"));
		fs.chmodSync(file, 0o600); fs.linkSync(file, path.join(directory, "linked.json"));
		assert.throws(() => store.getPreferences(), errorCode("storage_unavailable"));
		assert.equal(fs.readFileSync(file, "utf8"), original);
	}));
	it("keeps separate profile directories independent", () => fixture(first => fixture(second => {
		firstSheet(first);
		assert.equal(first.listSheets().total, 1); assert.equal(second.listSheets().total, 0);
		assert.equal(second.listCheckpoints().total, 0); assert.equal(second.listGenerations().total, 0);
	})));
});
