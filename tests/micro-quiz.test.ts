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

const numeric = {
	kind: "numeric", correct: "2.5", unit: "V",
	prompt: "Quelle tension mesure-t-on en A par rapport à la masse ?",
	diagram: { kind: "divider", labels: ["fr", "5 V", "10 kΩ", "10 kΩ"] },
	hint: "Compare les deux résistances.", explanation: "Le montage divise la tension par deux.",
};
const explain = {
	kind: "explain", correct: "Le rappel fixe le potentiel de la broche.",
	prompt: "Pourquoi cette entrée change-t-elle de comportement si tu enlèves la résistance ?",
	diagram: { kind: "pull-up", labels: ["fr", "3,3 V", "10 kΩ", "open"] },
	hint: "Cherche un chemin vers un potentiel défini.", explanation: "Le bouton est ouvert.",
};

test("the mixed batch preserves server levels and circuit information, without leaking either solution", () => {
	const cards = [
		{ ...card, level: "reinforce" as const },
		{ notion: "Pont diviseur", question: "Comment déterminer la sortie ?", answer: "Appliquer la loi du diviseur.", previous: [], level: "apply" as const },
		{ notion: "GPIO", question: "Que fait un rappel au positif ?", answer: "Il fixe le niveau haut.", previous: [], level: "challenge" as const },
	];
	const items = [{ source: 0, quiz: { ...quiz, kind: "choice" } }, { source: 1, quiz: numeric }, { source: 2, quiz: explain }];
	const draftContext = quizDraftContext(cards);
	assert.ok(checkPluginSchema(draftContext.tools[0]!.parameters, { items }));
	const drafts = readQuizDraft({ items }, cards);
	assert.deepEqual(drafts.map(draft => draft.quiz.kind), ["choice", "numeric", "explain"]);
	assert.deepEqual(drafts.map(draft => draft.quiz.level), cards.map(c => c.level));
	const verifier = quizCheckContext(cards, drafts);
	for (const context of [draftContext, verifier]) {
		const parsed = JSON.parse(context.messages[0]!.content).items;
		for (const [source, c] of cards.entries()) assert.equal(parsed[source].level, c.level);
	}
	const input = verifier.messages[0]!.content;
	for (const text of [numeric.correct, numeric.explanation, explain.correct, explain.explanation]) assert(!input.includes(text));
	assert.doesNotMatch(input, /"correctIndex"|"solution"|"correctValue"|"explanation"/);
	const parsed = JSON.parse(input).items;
	assert.equal(parsed[1].unit, "V");
	assert.match(parsed[1].diagram.alt, /10 kΩ/);
	assert.match(parsed[2].diagram.alt, /ouvert/);
	const solution = "Sans résistance et bouton ouvert, le potentiel de la broche devient indéfini.";
	const verdicts = [
		{ source: 2, correct: solution, explanation: "L’entrée à haute impédance n’est plus reliée à une référence." },
		check, { source: 1, correct: "+02,50", explanation: "Les résistances égales partagent les 5 V en deux." },
	];
	const approved = readQuizCheck({ items: verdicts }, drafts);
	assert.equal(approved.length, 3);
	assert.equal(approved[1]?.quiz.correctValue, "2.5");
	assert.equal(approved[2]?.quiz.solution, solution);
	assert.equal(drafts[2]?.quiz.solution, explain.correct);
	assert.equal(approved[2]?.quiz.explanation, verdicts[0]!.explanation);
});

test("numeric checking requires an exact independent result and an unambiguous unit", () => {
	const read = (patch: object) => readQuizDraft({ items: [{ source: 0, quiz: { ...numeric, ...patch } }] }, [card]);
	for (const bad of [
		{ level: "challenge" }, { kind: "choice" }, { distractors: ["1", "3"] },
		{ unit: undefined }, { unit: "<b>V</b>" }, { unit: "2,50 V" }, { unit: "V = 2.5" },
		{ correct: "2.5 V" }, { correct: "2e5" },
		{ hint: "Essaie +2,50 V" }, { prompt: "Réponse = 02.500 V." },
		{ diagram: { kind: "divider", labels: ["fr", "5 V", "10 kΩ", "0 Ω"] } },
	]) assert.deepEqual(read(bad), [], JSON.stringify(bad));
	const drafts = read({});
	assert.equal(drafts.length, 1);
	for (const correct of ["−2.50", "2,5000000000000001", "2,5 V", "2.5e0", ""]) {
		assert.deepEqual(readQuizCheck({ items: [{ ...check, correct }] }, drafts), []);
	}
	assert.equal(read({ ...numeric, diagram: { kind: "wire", labels: ["fr", "−1,25 V"] },
		correct: "−1,25", hint: "Vérifie le sens de la mesure.", prompt: "Que lit le voltmètre en B ?" }).length, 1);
});

test("self-explanations cannot reuse the prompt or receive a proposed solution through the blind check", () => {
	const read = (patch: object) => readQuizDraft({ items: [{ source: 0, quiz: { ...explain, ...patch } }] }, [card]);
	for (const bad of [
		{ unit: "" }, { distractors: ["faux", "vrai"] }, { correct: explain.prompt },
		{ kind: "unknown" }, { hint: explain.correct }, { correct: " " },
	]) assert.deepEqual(read(bad), []);
	const drafts = read({});
	assert.equal(drafts.length, 1);
	for (const correct of ["", explain.hint, explain.prompt, "<script>alert(1)</script>"]) {
		assert.deepEqual(readQuizCheck({ items: [{ ...check, correct }] }, drafts), []);
	}
});
