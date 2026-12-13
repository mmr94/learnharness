import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, type TestContext } from "node:test";
import { isShortReviewChoice, isStoredReviewQuiz, type ReviewDiagram, type StoredReviewQuiz } from "../src/core/study-review.ts";
import { loadReviewQuiz } from "../src/server/study/review-quiz.ts";

const hash = "a".repeat(64);
const other = "b".repeat(64);
const diagram: ReviewDiagram = {
	alt: "Segment AB", height: 80, lines: [[0, 0, 320, 80]], labels: [[20, 20, "A"], [300, 60, "B"]],
};
const quiz: StoredReviewQuiz = {
	prompt: "Combien de segments ?", hint: "Repère les extrémités.",
	choices: ["0", "1", "2", "3"], correctIndex: 1, explanation: "A et B délimitent un seul segment.", diagram,
};
const bank = { version: 1, cards: { [hash]: quiz } };

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-quiz-"));
	t.after(() => fs.rmSync(root, { force: true, recursive: true }));
	const file = path.join(root, "quiz-bank.json");
	const directory = path.join(root, "reviews");
	const write = (value: unknown) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
	return { file, directory, write, load: () => loadReviewQuiz(directory, hash) };
}

it("validates the private snapshot before and after the answer, including choice zero", () => {
	assert.ok(isStoredReviewQuiz(quiz));
	assert.ok(isStoredReviewQuiz({ ...quiz, choices: ["A", "B"], selectedIndex: 0, diagram: undefined }));
	assert.ok(isShortReviewChoice(0) && isShortReviewChoice(3));
	for (const index of [-1, 0.1, 4, NaN, "1", null, false]) {
		assert.equal(isShortReviewChoice(index), false);
		assert.equal(isStoredReviewQuiz({ ...quiz, correctIndex: index }), false);
		assert.equal(isStoredReviewQuiz({ ...quiz, selectedIndex: index }), false);
	}
	for (const patch of [
		{ choices: ["a"], correctIndex: 0 }, { choices: ["a", "b", "c", "d", "e"] },
		{ choices: ["a", "b"], correctIndex: 2 }, { choices: ["a", "b"], selectedIndex: 2 },
		{ choices: ["é", " e\u0301 "] }, { choices: ["a", " "] }, { choices: ["a", "b".repeat(301)] },
		{ prompt: " " }, { prompt: "a".repeat(501) }, { hint: null }, { hint: "a".repeat(501) },
		{ explanation: "" }, { explanation: "a".repeat(1201) }, { extra: true },
	]) assert.equal(isStoredReviewQuiz({ ...quiz, ...patch }), false);
});

it("constrains diagram labels, lines and coordinates to the declared viewport", () => {
	assert.ok(isStoredReviewQuiz({ ...quiz, diagram: { ...diagram, height: 260, lines: [[0, 0, 320, 260]] } }));
	for (const patch of [
		{ height: 79 }, { height: 261 }, { height: NaN }, { alt: "" }, { alt: "x".repeat(501) }, { url: "x" },
		{ lines: [[0, 1, 2]] }, { lines: [[0, 1, 2, 3, 4]] }, { lines: [[-1, 0, 0, 0]] },
		{ lines: [[0, 81, 0, 0]] }, { lines: [[0, 0, 321, 0]] }, { lines: [[0, 0, 0, NaN]] },
		{ labels: [[0, 81, "A"]] }, { labels: [[321, 0, "A"]] }, { labels: [[0, 1, "A", "B"]] },
		{ labels: [[0, 1, "x".repeat(49)]] }, { labels: [[0, 1, 2]] },
		{ labels: Array(25).fill(diagram.labels[0]) }, { lines: Array(97).fill(diagram.lines[0]) },
	]) assert.equal(isStoredReviewQuiz({ ...quiz, diagram: { ...diagram, ...patch } }), false);
});

it("reshuffles each new presentation without changing the saved key, file or previous snapshot", t => {
	const f = fixture(t);
	f.write(bank);
	const draws = [0, 0, 0, 3, 2, 1];
	t.mock.method(crypto, "randomInt", () => draws.shift()!);
	const first = f.load();
	assert.deepEqual(f.load(), quiz);
	assert.deepEqual(first, { ...quiz, choices: ["1", "2", "3", "0"], correctIndex: 0 });
	assert.deepEqual(draws, []);
	assert.equal(fs.readFileSync(f.file, "utf8"), JSON.stringify(bank));
});

it("selects only the requested content hash in this profile, ignoring malformed unrelated variants", t => {
	const a = fixture(t), b = fixture(t);
	a.write({ version: 1, cards: { [hash]: quiz, [other]: null } });
	assert.equal(b.load(), undefined);
	b.write({ version: 1, cards: { [hash]: { ...quiz, prompt: "Question B" } } });
	assert.equal(a.load()?.prompt, quiz.prompt);
	assert.equal(b.load()?.prompt, "Question B");
	for (const key of [undefined, other, "c".repeat(64), "a", "../quiz-bank.json", "__proto__"])
		assert.equal(loadReviewQuiz(a.directory, key), undefined);
});

it("silently falls back to native review on malformed, unknown or already answered bank entries", t => {
	const f = fixture(t);
	const error = t.mock.method(console, "error", () => {});
	const warn = t.mock.method(console, "warn", () => {});
	for (const value of [
		null, { ...bank, version: 2 }, { ...bank, extra: true }, { ...bank, cards: [] },
		{ version: 1, cards: { ...bank.cards, extra: quiz } },
		{ version: 1, cards: { [hash]: { ...quiz, selectedIndex: 0 } } },
		{ version: 1, cards: { [hash]: { ...quiz, answer: "x" } } },
	]) {
		f.write(value);
		assert.equal(f.load(), undefined);
	}
	fs.writeFileSync(f.file, "{");
	assert.equal(f.load(), undefined);
	assert.equal(error.mock.callCount() + warn.mock.callCount(), 0);
});

it("refuses shared files, hard links, symbolic links, directories and oversized banks", t => {
	const f = fixture(t);
	f.write(bank);
	fs.chmodSync(f.file, 0o644);
	assert.equal(f.load(), undefined);
	fs.chmodSync(f.file, 0o600);
	const target = f.file + ".copy";
	fs.linkSync(f.file, target);
	assert.equal(f.load(), undefined);
	fs.unlinkSync(f.file);
	fs.symlinkSync(target, f.file);
	assert.equal(f.load(), undefined);
	fs.unlinkSync(f.file);
	fs.mkdirSync(f.file);
	assert.equal(f.load(), undefined);
	fs.rmdirSync(f.file);
	const json = JSON.stringify(bank);
	fs.writeFileSync(f.file, json + " ".repeat(2 * 1024 * 1024 - Buffer.byteLength(json)), { mode: 0o600 });
	assert.ok(f.load());
	fs.appendFileSync(f.file, " ");
	assert.equal(f.load(), undefined);
});
