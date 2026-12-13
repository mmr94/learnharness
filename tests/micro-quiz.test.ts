import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { quizCheckContext, quizDraftContext, readQuizCheck, readQuizDraft } from "../src/agent/review-variants.ts";
import { checkPluginSchema } from "../src/core/plugin-validation.ts";
import { isStoredReviewQuiz } from "../src/core/study-review.ts";

const card = {
	notion: "Aire", question: "Comment calculer l’aire d’un rectangle ?",
	answer: "Multiplie la longueur par la largeur.", previous: ["Quelle est l’aire d’un rectangle de 2 cm sur 3 cm ?"],
};
const quiz = {
	prompt: "Quelle est l’aire de ce rectangle ?", correct: "12 cm²", distractors: ["7 cm²", "14 cm²"],
	hint: "Compte les cases d’une ligne puis le nombre de lignes.",
	explanation: "Le produit donne 12 cm².",
	diagram: { kind: "comparison", labels: ["Longueur", "4 cm", "Largeur", "3 cm"] },
};
const draft = { source: 0, quiz };
const check = { source: 0, correct: quiz.correct, explanation: "En multipliant 4 cm par 3 cm, on obtient 12 cm²." };

test("the tool requests a fresh problem using only indexed card material and bounded plain JSON arrays", () => {
	const cards = [{ ...card, id: "private-id", learnerAnswer: "private-message" }];
	const context = quizDraftContext(cards);
	assert.deepEqual(JSON.parse(context.messages[0]!.content), { items: [{ ...card, source: 0 }] });
	assert.equal(context.tools.length, 1);
	const tool = context.tools[0]!;
	assert.equal(tool.name, "submit_result");
	assert.doesNotMatch(JSON.stringify(tool.parameters), /prefixItems|anyOf|oneOf|\$ref/);
	assert.ok(checkPluginSchema(tool.parameters, { items: [draft] }));
	assert.ok(checkPluginSchema(tool.parameters, { items: [] }));
	for (const bad of [{ distractors: ["one"] }, { correctIndex: 1 }, { diagram: { kind: "svg", labels: ["a", "b"] } }]) {
		assert.ok(!checkPluginSchema(tool.parameters, { items: [{ source: 0, quiz: { ...quiz, ...bad } }] }));
	}
	assert.throws(() => quizDraftContext([]), /invalid_batch/);
	assert.throws(() => quizDraftContext(Array(4).fill(card)), /invalid_batch/);
	assert.throws(() => quizDraftContext([{ ...card, answer: "é".repeat(50_000) }]), /invalid_batch/);
});

test("shuffle before independent solving, hide the proposed key and rationale, publish only the checker explanation", t => {
	t.mock.method(crypto, "randomInt", () => 0);
	const drafts = readQuizDraft({ items: [draft] }, [card]);
	const stored = drafts[0]!.quiz;
	assert.ok(isStoredReviewQuiz(stored));
	assert.equal(stored.correctIndex, 2);
	assert.deepEqual(stored.choices, [...quiz.distractors, quiz.correct]);
	assert.equal(stored.diagram?.alt, "Longueur — 4 cm. Largeur — 3 cm");
	const context = quizCheckContext([card], drafts);
	assert.deepEqual(JSON.parse(context.messages[0]!.content), { items: [{
		...card, source: 0, prompt: quiz.prompt, choices: stored.choices, hint: quiz.hint, diagram: stored.diagram,
	}] });
	assert.ok(checkPluginSchema(context.tools[0]!.parameters, { items: [check] }));
	const approved = readQuizCheck({ items: [check] }, drafts);
	assert.deepEqual(approved, [{ source: 0, quiz: { ...stored, explanation: check.explanation } }]);
	assert.equal(stored.explanation, quiz.explanation);
});

test("invalid exercises, repeated questions and literal clues never reach the verifier", () => {
	for (const bad of [
		{ prompt: card.question }, { prompt: " " + card.previous[0]!.toUpperCase().replaceAll(" ", "   ") },
		{ prompt: card.previous[0]!.replace(" ?", "...") },
		{ prompt: "Aire égale à 12 cm² ?" }, { hint: "Trouve 12 CM2." }, { hint: " " }, { explanation: " " },
		{ correct: "2", hint: "Retiens 2." }, { distractors: ["7 cm²", " 7  CM2"] },
		{ distractors: ["12 cm²", "13 cm²"] }, { distractors: ["A) 11", "B) 13"] }, { hint: "Première option." },
		{ hint: "<svg onload='x'>" }, { explanation: "**Vérifie**" }, { correct: "a\u202Eb" }, { selectedIndex: 1 },
		{ diagram: { kind: "flow", labels: ["A", "B", "C", "D", "E"] } },
		{ diagram: { kind: "comparison", labels: ["x", "2"] } },
		{ diagram: { kind: "flow", labels: ["Solution", "12 cm²"] } },
		{ diagram: { kind: "timeline", labels: ["étape", "x".repeat(29)] } },
	]) {
		assert.deepEqual(readQuizDraft({ items: [{ source: 0, quiz: { ...quiz, ...bad } }] }, [card]), [], JSON.stringify(bad));
	}
});

test("a number may be a given in the prompt while explicit disclosures still fail", () => {
	const cards = [{ notion: "Division", question: "Que vaut un nombre non nul divisé par lui-même ?",
		answer: "Le quotient vaut un.", previous: [] }];
	const numeric = {
		prompt: "Que renvoie 1 ÷ 1 ?", correct: "1", distractors: ["0", "2"],
		hint: "Compare le numérateur et le dénominateur.", explanation: "Les termes sont identiques et non nuls.",
	};
	const read = (prompt: string) => readQuizDraft({ items: [{ source: 0, quiz: { ...numeric, prompt } }] }, cards);
	assert.equal(read(numeric.prompt).length, 1);
	assert.equal(read("Que renvoie 11 ÷ 11 ?").length, 1);
	assert.deepEqual(read("Que renvoie 1 ÷ 1 ? Réponse = 1"), []);
	assert.deepEqual(read("1 ?"), []);
});

test("partial batches keep original indices, reject duplicate sources and never recycle the same prompt", () => {
	const cards = [card, card, card];
	const last = { source: 2, quiz: { ...quiz, prompt: "Quelle surface couvre le tapis de 3 cm sur 4 cm ?", diagram: undefined } };
	const drafts = readQuizDraft({ items: [draft, draft, last] }, cards);
	assert.deepEqual(drafts.map(item => item.source), [2]);
	assert.ok(!("diagram" in drafts[0]!.quiz));
	assert.deepEqual(JSON.parse(quizCheckContext(cards, drafts).messages[0]!.content).items[0].source, 2);
	const checked = { ...check, source: 2 };
	assert.equal(readQuizCheck({ items: [checked] }, drafts).length, 1);
	assert.deepEqual(readQuizCheck({ items: [check] }, drafts), []);
	assert.deepEqual(readQuizDraft({ items: [last] }, [card]), []);
	assert.equal(readQuizDraft({ items: [draft, { ...draft, source: 1 }, last] }, cards).length, 2);
	assert.equal(readQuizDraft({ items: [null, draft, last] }, cards).length, 2);
	assert.deepEqual(readQuizDraft({ items: [draft, last, null, null] }, cards), []);
});

test("no approval on abstention, disagreement, duplicate verdicts, untrusted metadata or unsafe feedback", () => {
	const drafts = readQuizDraft({ items: [draft] }, [card]);
	assert.equal(drafts.length, 1);
	for (const items of [
		[], [check, check], [{ ...check, correct: quiz.distractors[0] }], [{ ...check, correct: "12 CM²" }],
		[{ ...check, explanation: " " }], [{ ...check, explanation: "<b>Solution</b>" }],
		[{ ...check, explanation: "Choice B" }], [{ ...check, correctIndex: 0 }],
	]) assert.deepEqual(readQuizCheck({ items }, drafts), []);
	assert.deepEqual(readQuizCheck({ items: [check], approved: true }, drafts), []);
});
