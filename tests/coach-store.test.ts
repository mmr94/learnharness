import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createCoachStore, type CoachState } from "../src/store/coach.ts";

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-coach-store-"));
	t.after(() => fs.rmSync(root, { force: true, recursive: true }));
	const directory = path.join(root, "first");
	return { root, directory, file: path.join(directory, "coach.json"), store: createCoachStore(directory) };
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function prepare(state: CoachState) {
	state.pending = true;
	state.nextRun = 42000;
	state.failures = 1;
	state.budget = { day: "2026-12-13", used: 2, graded: 1 };
	state.exercises.push({
		id: "ex1", cardId: "card1", notion: "Somme", kind: "quiz",
		prompt: "1 + 1 ?", choices: ["1", "2"], hint: "Compter", solution: "2",
		explanation: "Deux unités.", createdAt: 40,
	});
	state.sources.ex1 = hash("source");
	state.nextLesson = "Les dizaines";
	state.lessonSources = ["ex1"];
}
function answer(state: CoachState) {
	state.answers.ex1 = hash("private-submission");
	state.feedback.push({
		attempt: { exerciseId: "ex1", cardId: "card1", at: 41, result: "incorrect", assisted: true },
		solution: "2", explanation: "Deux unités.", feedback: "",
	});
}

test("coach recovers pending work, budget and feedback privately across restarts", t => {
	const { directory, root, store, file } = fixture(t);
	const initial = store.read();
	assert.equal(fs.existsSync(directory), false);
	store.update(prepare);
	createCoachStore(directory).update(answer);
	const restored = createCoachStore(directory).read();
	assert.equal(restored.feedback[0]?.attempt.assisted, true);
	assert.equal(restored.pending, true);
	assert.equal(restored.nextRun, 42000);
	assert.equal(restored.failures, 1);
	assert.equal(restored.budget.graded, 1);
	assert.equal(restored.budget.used, 2);
	assert.equal(restored.answers.ex1, hash("private-submission"));
	assert.equal(fs.statSync(file).mode & 0o777, 0o600);
	assert.doesNotMatch(fs.readFileSync(file, "utf8"), /private-submission/);
	assert.deepEqual(createCoachStore(path.join(root, "second")).read(), initial);
});

test("coach carries forward the original ledger and persists per-card retry deadlines", t => {
	const { directory, store, file } = fixture(t);
	store.update(prepare);
	const old = JSON.parse(fs.readFileSync(file, "utf8"));
	delete old.deferred;
	fs.writeFileSync(file, JSON.stringify(old));
	assert.deepEqual(store.read().deferred, {});
	store.update(state => { state.deferred.card1 = 123456; });
	assert.throws(() => store.update(state => { state.deferred.card2 = -1; }));
	const restored = createCoachStore(directory).read();
	assert.deepEqual(restored.deferred, { card1: 123456 });
	assert.equal(restored.budget.used, 2);
});

test("coach rejects incomplete receipts, duplicate awards and raw answers without altering previous state", t => {
	const { store, file } = fixture(t);
	store.update(prepare);
	const before = fs.readFileSync(file);
	assert.throws(() => store.update(state => { answer(state); delete state.answers.ex1; }));
	assert.throws(() => store.update(state => { answer(state); answer(state); }));
	assert.throws(() => store.update(state => { answer(state); state.feedback[0]!.attempt.cardId = "other"; }));
	assert.throws(() => store.update(state => { answer(state); state.answers.ex1 = "raw answer"; }));
	assert.throws(() => store.update(state => { Object.assign(state, { answer: "raw answer" }); }));
	assert.throws(() => store.update(state => { state.budget.used = -1; }));
	assert.throws(() => store.update(state => { state.nextLesson = "x".repeat(501); }));
	assert.deepEqual(fs.readFileSync(file), before);
});

test("missing and damaged ledgers cannot be confused or replaced via links", t => {
	const { directory, root, file, store } = fixture(t);
	store.update(prepare);
	fs.chmodSync(file, 0o644);
	assert.throws(() => store.update(answer));
	fs.chmodSync(file, 0o600);
	const linked = path.join(root, "linked");
	fs.symlinkSync(directory, linked);
	assert.throws(() => createCoachStore(linked).read());
	fs.linkSync(file, file + ".copy");
	assert.throws(() => store.read());
	fs.unlinkSync(file);
	fs.symlinkSync(file + ".copy", file);
	assert.throws(() => store.update(answer));
	fs.unlinkSync(file);
	fs.writeFileSync(file, "private damaged data", { mode: 0o600 });
	assert.throws(() => store.update(prepare), /^Error: Cannot read coach ledger$/);
	assert.equal(fs.readFileSync(file, "utf8"), "private damaged data");
});
