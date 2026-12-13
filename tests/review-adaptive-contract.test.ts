import assert from "node:assert/strict";
import { it } from "node:test";
import {
	isReviewNumber, isStoredReviewQuiz, reviewQuizCorrect, sameReviewNumber,
	type StoredReviewQuiz,
} from "../src/core/study-review.ts";

const common = {
	prompt: "Quelle est la chute de tension dans le fil idéal ?",
	choices: [], hint: "Compare ses extrémités.", explanation: "Les deux bornes sont au même potentiel.",
};
const choice = { ...common, choices: ["0 V", "5 V"], correctIndex: 0 } satisfies StoredReviewQuiz;
const numeric = { ...common, kind: "numeric", correctValue: "0", unit: "V" } satisfies StoredReviewQuiz;
const explain = { ...common, kind: "explain", solution: "La chute est nulle." } satisfies StoredReviewQuiz;

it("compares localized signed decimals without converting values to floating point", () => {
	for (const [left, right] of [
		["−1,250", "-001.25"], ["+,50", ".5"], ["0.0", "−0"], ["-0,0100", "−.01"],
		["1".repeat(32), "1".repeat(32)],
	] as const) {
		assert.ok(sameReviewNumber(left, right));
		assert.ok(sameReviewNumber(right, left));
	}
	assert.equal(sameReviewNumber("9007199254740992", "9007199254740993"), false);
	assert.equal(sameReviewNumber("1.00000000000000001", "1.00000000000000002"), false);
	assert.equal(sameReviewNumber("−0.5", "0,50"), false);
	assert.equal(sameReviewNumber("10", "1"), false);
	assert.equal(sameReviewNumber("1,2", "1,02"), false);
});

it("rejects partial, oversized or non-decimal answers and never scores invalid pairs as equal", () => {
	for (const input of ["", " ", "+", "--1", "−+2", ",", "3.", "3,", "1,2.3", "1 000", " 1", "1\n",
		"1e5", "0x10", "NaN", "Infinity", "1V", "1".repeat(33)]) {
		assert.equal(isReviewNumber(input), false, JSON.stringify(input));
		assert.equal(sameReviewNumber(input, input), false);
		assert.equal(isStoredReviewQuiz({ ...numeric, correctValue: input }), false);
		assert.equal(isStoredReviewQuiz({ ...numeric, enteredValue: input }), false);
	}
	for (const input of [null, 0, 5, undefined, {}, ["1"], true]) assert.equal(isReviewNumber(input), false);
});

it("validates only the matching answer format for each stored exercise and accepts legacy quizzes", () => {
	for (const quiz of [choice, { ...choice, kind: "choice" }, numeric, explain]) {
		assert.ok(isStoredReviewQuiz(quiz));
		for (const level of ["reinforce", "apply", "challenge"]) assert.ok(isStoredReviewQuiz({ ...quiz, level }));
		for (const patch of [{ level: "easy" }, { level: null }, { kind: "other" }, { extra: 1 }, { isCorrect: true }])
			assert.equal(isStoredReviewQuiz({ ...quiz, ...patch }), false);
	}
	for (const unit of ["", "kΩ", "m/s²", "N · m"]) assert.ok(isStoredReviewQuiz({ ...numeric, unit }));
	for (const unit of [" ", "V\nX", "V\u202e", "<span>", "V".repeat(25), null, 0, undefined])
		assert.equal(isStoredReviewQuiz({ ...numeric, unit }), false);
	for (const quiz of [numeric, explain]) {
		for (const patch of [{ choices: ["A", "B"] }, { choices: null }, { correctIndex: 0 }, { selectedIndex: 0 }])
			assert.equal(isStoredReviewQuiz({ ...quiz, ...patch }), false);
	}
	for (const quiz of [choice, explain]) {
		for (const patch of [{ unit: "V" }, { correctValue: "0" }, { enteredValue: "1" }])
			assert.equal(isStoredReviewQuiz({ ...quiz, ...patch }), false);
	}
	for (const quiz of [numeric, choice]) assert.equal(isStoredReviewQuiz({ ...quiz, solution: "0" }), false);
	for (const solution of [null, undefined, " ", "a".repeat(1201)])
		assert.equal(isStoredReviewQuiz({ ...explain, solution }), false);
});

it("derives an objective result only for answered numeric and multiple-choice exercises", () => {
	for (const quiz of [undefined, choice, numeric, explain]) assert.equal(reviewQuizCorrect(quiz), undefined);
	assert.ok(isStoredReviewQuiz({ ...numeric, enteredValue: "−0,0" }));
	assert.equal(reviewQuizCorrect({ ...numeric, enteredValue: "−0,0" }), true);
	assert.equal(reviewQuizCorrect({ ...numeric, enteredValue: "1" }), false);
	assert.equal(reviewQuizCorrect({ ...choice, selectedIndex: 0 }), true);
	assert.equal(reviewQuizCorrect({ ...choice, selectedIndex: 1 }), false);
});
