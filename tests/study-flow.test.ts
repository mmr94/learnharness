import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import type { StudyGeneratedSheet, StudySourceSnapshot } from "../src/core/study.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-complete-flow-"));
process.env.LH_DATA_DIR = path.join(home, "unused-default-data");
process.env.LH_AUTH_FILE = path.join(home, "unused-default-auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n", { mode: 0o600 });
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { createStudyFlowFixture, studyFlowResult, seedStudyFlowBrowserProfile } = await import("./helpers/study-flow-fixture.ts");

async function fixture(t: TestContext, suffix: string, produce?: (source: StudySourceSnapshot, call: number) => unknown | Promise<unknown>) {
	const profile = await createStudyFlowFixture({ directory: path.join(home, suffix), suffix, produce });
	t.after(() => profile.dispose()); return profile;
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

test("native checkpoint → simulated generation → native cards → timed recall survives restart without duplicate FSRS", async t => {
	const f = await fixture(t, "complete");
	assert.deepEqual(await f.flashcards.readiness(), { duePropositions: 0, newAvailable: 0, nextDue: null });
	const accepted = await f.generate(); const ready = await f.settle(accepted.id);
	assert.equal(ready.state, "ready"); assert(ready.appliedSheetId); assert.equal(f.calls.length, 1);
	const sheet = f.study.getSheet(ready.appliedSheetId)!;
	assert.equal(sheet.source.sourceDigest, f.source(f.record.id, "voltage").sourceDigest);
	assert(sheet.source.evidence.some(item => item.kind === "native-question" && item.observedResult === "correct"));
	assert(sheet.source.evidence.every(item => f.record.messages.some(message => message.id === item.messageId)));
	const imported = await f.cards.import({ sheetId: sheet.id, sheetVersion: sheet.version, expectedSheetRevision: sheet.revision, requestId: "complete_import" });
	assert.equal(imported.status, "ready"); assert.equal(imported.importedCards, 2);
	assert(imported.cards.every(card => card.propositionId.startsWith("manual:")), "The end-to-end test must retain the actual native opaque identity.");
	const scope = await f.cards.reviewScope(sheet.id);
	const beforeRead = structuredClone(f.nativeDisk());
	assert.deepEqual(await f.flashcards.readiness(scope), { duePropositions: 0, newAvailable: 2, nextDue: null });
	assert.deepEqual(f.nativeDisk(), beforeRead, "Readiness cannot create a ticket or rewrite any schedule.");
	let review = await f.reviews.start({ budgetMinutes: 3, scope, sheetId: sheet.id, requestId: "complete_session" });
	review = await f.reviews.act(review.id, { action: "next", expectedRevision: review.revision, requestId: "complete_next_1" });
	assert(review.current); assert.equal(review.current.revealed, false); assert.equal(review.current.answer, undefined);
	assert.equal(review.current.propositionName, undefined);
	f.advance(4_000);
	review = await f.reviews.act(review.id, { action: "reveal", expectedRevision: review.revision, requestId: "complete_reveal_1" });
	assert(review.current?.answer);
	const firstRating = { action: "rate" as const, rating: 3 as const, expectedRevision: review.revision, requestId: "complete_rating_1" };
	review = await f.reviews.act(review.id, firstRating);
	assert.equal(review.counts.reviewed, 1); assert.equal(review.counts.good, 1);
	const firstNative = structuredClone(f.nativeDisk());
	review = await f.reviews.act(review.id, { action: "next", expectedRevision: review.revision, requestId: "complete_next_2" });
	assert(review.current); assert.equal(review.current.answer, undefined);
	const beforeRestart = review;
	await f.restart();
	review = await f.reviews.get(review.id);
	assert.equal(review.status, "paused"); assert.equal(review.pauseReason, "restart"); assert.equal(review.current?.needsRefresh, true);
	assert.equal(review.elapsedActiveMs, beforeRestart.elapsedActiveMs); assert.equal(review.counts.reviewed, 1);
	const replay = await f.reviews.act(review.id, firstRating);
	assert.equal(replay.counts.reviewed, 1); assert.deepEqual(f.nativeDisk(), firstNative, "A replayed host command cannot grade the native proposition again.");
	review = await f.reviews.act(review.id, { action: "resume", expectedRevision: review.revision, requestId: "complete_resume" });
	review = await f.reviews.act(review.id, { action: "next", expectedRevision: review.revision, requestId: "complete_refreshed_ticket" });
	assert(review.current && !review.current.needsRefresh); assert.equal(review.current.answer, undefined);
	review = await f.reviews.act(review.id, { action: "reveal", expectedRevision: review.revision, requestId: "complete_reveal_2" });
	review = await f.reviews.act(review.id, { action: "rate", rating: 3, expectedRevision: review.revision, requestId: "complete_rating_2" });
	assert.equal(review.counts.reviewed, 2);
	const disk = f.nativeDisk();
	assert.equal(disk.reviews.length, 2);
	assert(Object.values(disk.propositions).every((value) => (value as { schedule: { reps: number } }).schedule.reps === 1));
	const readiness = await f.flashcards.readiness(scope);
	assert.equal(readiness.duePropositions, 0); assert.equal(readiness.newAvailable, 0); assert(readiness.nextDue);
	assert.equal(f.calls.length, 1, "Review, import, pause and recovery do not invoke a model.");
});

test("the full pipeline remains profile-owned and ignores another profile's source identities", async t => {
	const a = await fixture(t, "profile_a"), b = await fixture(t, "profile_b");
	const ready = await a.settle((await a.generate()).id); assert(ready.appliedSheetId);
	const sheet = a.study.getSheet(ready.appliedSheetId)!;
	await a.cards.import({ sheetId: sheet.id, sheetVersion: sheet.version, expectedSheetRevision: sheet.revision, requestId: "profile_a_cards" });
	assert.equal(b.study.getSheet(sheet.id), null); assert.equal(b.study.getGeneration(ready.id), null);
	assert.equal(b.study.listCheckpoints().total, 0); assert.equal((await b.flashcards.getState()).propositions.length, 0);
	assert.throws(() => b.source(a.record.id, "voltage"), /source|available/i);
	assert.equal((await b.coordinator.processChat(a.record.id, { origin: "live" })).proposed.length, 0);
	assert.equal(b.calls.length, 0); assert.equal(a.calls.length, 1);
});

test("a changed native source retains the simulated result without publishing a false sheet", async t => {
	const gate = deferred<StudyGeneratedSheet>(); let acceptedSource!: StudySourceSnapshot;
	const f = await fixture(t, "source_stale", source => { acceptedSource = source; return gate.promise; });
	const accepted = await f.generate();
	for (let attempt = 0; !f.calls.length && attempt < 100; attempt++) await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.calls.length, 1);
	f.updateRecord(record => { record.tree!.nodes[0]!.summary = "Le sujet a été modifié pendant la génération."; });
	gate.resolve(studyFlowResult(acceptedSource));
	const ready = await f.settle(accepted.id);
	assert.equal(ready.state, "ready"); assert(ready.result); assert.equal(ready.appliedSheetId, undefined);
	assert.equal(f.study.listSheets().total, 0);
});

test("a new generation cannot overwrite a manual edit and native card schedules remain intact", async t => {
	const gate = deferred<StudyGeneratedSheet>(); let delayedSource!: StudySourceSnapshot;
	const f = await fixture(t, "manual_edit", (source, call) => { if (call === 0) return studyFlowResult(source); delayedSource = source; return gate.promise; });
	const first = await f.settle((await f.generate()).id); assert(first.appliedSheetId);
	let sheet = f.study.getSheet(first.appliedSheetId)!;
	const imported = await f.cards.import({ sheetId: sheet.id, sheetVersion: sheet.version, expectedSheetRevision: sheet.revision, requestId: "manual_initial_cards" });
	const scope = await f.cards.reviewScope(sheet.id), ticket = (await f.flashcards.next(scope)).ticket!;
	await f.flashcards.reveal(ticket.id); await f.flashcards.rate({ ticketId: ticket.id, rating: 3, requestId: "manual_existing_schedule" });
	const native = structuredClone(f.nativeDisk());
	const checkpoint = f.study.getCheckpoint(sheet.checkpointId)!;
	const accepted = await f.generations.start({ checkpointId: checkpoint.id, expectedCheckpointRevision: checkpoint.revision, expectedSheetRevision: sheet.revision, requestId: "manual_regenerate", purpose: "manual", regenerate: true });
	for (let attempt = 0; f.calls.length < 2 && attempt < 100; attempt++) await new Promise<void>(resolve => setImmediate(resolve));
	sheet = f.study.editSheet({ id: sheet.id, expectedRevision: sheet.revision, content: { ...sheet.content, method: "Méthode personnelle conservée.\n\n    code_indente();" } });
	gate.resolve({ ...studyFlowResult(delayedSource), method: "Ce résultat tardif ne doit pas remplacer le brouillon sauvegardé." });
	const ready = await f.settle(accepted.id);
	assert.equal(ready.state, "ready"); assert(ready.result); assert.equal(ready.appliedSheetId, undefined);
	assert.equal(f.study.getSheet(sheet.id)!.content.method, sheet.content.method);
	const replay = await f.cards.import({ sheetId: sheet.id, sheetVersion: sheet.version, expectedSheetRevision: sheet.revision, requestId: "manual_edited_version" });
	assert.equal(replay.deckId, imported.deckId); assert.equal(replay.importedCards, 2);
	assert.deepEqual(f.nativeDisk(), native, "Editing the sheet never rewrites the native cards or their reviews.");
	assert.equal(f.calls.length, 2);
});

test("the browser seed produces a fresh standalone-compatible profile without a real provider", async () => {
	const seed = await seedStudyFlowBrowserProfile(path.join(home, "browser_seed"));
	assert.equal(fs.statSync(seed.authFile).mode & 0o777, 0o600); assert.equal(fs.readFileSync(seed.authFile, "utf8"), "{}\n");
	assert(fs.existsSync(path.join(seed.dataDirectory, "chats", seed.chatId + ".json")));
	assert(fs.existsSync(path.join(seed.dataDirectory, "core-plugin-data", "flashcards", "flashcards.json")));
	assert.equal(seed.paths.review, "/review?sheetId=" + encodeURIComponent(seed.sheetId));
});
