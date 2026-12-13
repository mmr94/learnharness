import assert from "node:assert/strict";
import { test } from "node:test";
import type { CoachAttempt, CoachCard, CoachExercise } from "../src/core/coach.ts";
import { buildCoachPlan } from "../src/core/coach-plan.ts";

const day = 86_400_000;
const card = (id: string, notion = id): CoachCard => ({
	id, notion, question: "Private question", answer: "Private answer", chatId: "lesson", messageId: id, recordedAt: 0,
});
const exercise = (id: string, cardId = "a"): CoachExercise => ({
	id, cardId, notion: "old name", kind: "open", prompt: "Problem " + id, hint: "Check the units",
	solution: "Hidden solution", explanation: "Hidden explanation", createdAt: 0,
});
const answer = (exerciseId: string, at: number, result: CoachAttempt["result"] = "correct", assisted = false): CoachAttempt =>
	({ exerciseId, at, result, assisted, cardId: "a" });
const base = {
	cards: [card("a")], exercises: [exercise("one"), exercise("two"), exercise("three")], attempts: [],
	due: 0, newAvailable: 0, now: 10 * day, preparing: false, nextLesson: null,
};

test("reading, FSRS counts and ungraded feedback never confer mastery", () => {
	const plan = buildCoachPlan({ ...base, due: 9, newAvailable: 3, attempts: [answer("one", day, "ungraded")] });
	assert.equal(plan.concepts[0]?.level, "new");
	assert.equal(plan.concepts[0]?.independent, 0);
	assert.equal(plan.concepts[0]?.attempts, 1);
	assert.equal(plan.mistakes, 0);
	assert.equal(plan.due, 9);
	assert.equal(plan.newAvailable, 3);
	assert.equal(plan.minutes, 5);
	assert.equal(plan.tasks.length, 1);
	assert.notEqual(plan.tasks[0]?.id, "one");
});

test("only distinct independent successes at least a day apart confirm a concept", () => {
	const one = answer("one", day);
	const level = (two: CoachAttempt) => buildCoachPlan({ ...base, attempts: [two, one] }).concepts[0]!;
	assert.equal(level(answer("two", 2 * day - 1)).level, "developing");
	assert.equal(level(answer("one", 2 * day)).attempts, 1);
	const assisted = level(answer("two", 2 * day, "correct", true));
	assert.equal(assisted.level, "developing");
	assert.equal(assisted.independent, 1);
	assert.equal(assisted.nextAt, 3 * day);
	const confirmed = level(answer("two", 2 * day));
	assert.equal(confirmed.level, "solid");
	assert.equal(confirmed.nextAt, 9 * day);
	const repeat = buildCoachPlan({ ...base, exercises: [exercise("one"), { ...exercise("two"), prompt: "  Problem one " }],
		attempts: [one, answer("two", 2 * day)] });
	assert.equal(repeat.concepts[0]?.level, "developing");
});

test("a mistake reopens a solid concept, then offers only the fresh variant after the pause", () => {
	const attempts = [answer("two", 2 * day), answer("one", day), answer("three", 4 * day, "incorrect")];
	const input = { ...base, exercises: [...base.exercises, exercise("variant")], attempts };
	const wait = buildCoachPlan({ ...input, now: 5 * day - 1 });
	assert.equal(wait.concepts[0]?.level, "fragile");
	assert.equal(wait.mistakes, 1);
	assert.equal(wait.tasks.length, 0);
	assert.equal(wait.minutes, 0);
	assert.equal(buildCoachPlan({ ...input, now: 5 * day }).tasks[0]?.id, "variant");
	const retry = buildCoachPlan({ ...input, attempts: [...attempts, answer("variant", 5 * day)] });
	assert.equal(retry.concepts[0]?.level, "developing");
	assert.equal(retry.concepts[0]?.nextAt, 8 * day);
	assert.equal(retry.mistakes, 0);
	assert.deepEqual(attempts.map(a => a.exerciseId), ["two", "one", "three"]);
});

test("only active evidence counts, and the same notion links its co-taught peers across courses", () => {
	const cards = [card("a", "Électricité"), { ...card("b", "Tension"), messageId: "a" },
		{ ...card("c", "électricité"), chatId: "practice", error: "Private error", recordedAt: 4 * day },
		{ ...card("d", "Résistance"), chatId: "practice", messageId: "c" },
		{ ...card("e", "Unrelated"), chatId: "another", messageId: "a" },
		{ ...card("future"), recordedAt: 20 * day }];
	const plan = buildCoachPlan({ ...base, cards, attempts: [answer("one", day), answer("two", 3 * day), answer("three", 11 * day)],
		exercises: [...base.exercises, exercise("new", "c"), exercise("removed", "deleted")] });
	assert.equal(plan.concepts.length, 4);
	const concept = plan.concepts.find(c => c.name === "Électricité")!;
	assert.equal(concept.independent, 2);
	assert.equal(concept.level, "fragile");
	assert.deepEqual(concept.cardIds, ["a", "c"]);
	assert.deepEqual(concept.related, ["Tension", "Résistance"]);
	assert.equal(plan.tasks[0]?.cardId, "c");
	assert.doesNotMatch(JSON.stringify(plan), /Private|Hidden|deleted|future/);
});

test("the next variant focuses on the particular card that needed help in another lesson", () => {
	const cards = [card("a", "Lois électriques"), { ...card("b", "Lois électriques"), chatId: "exercise" }];
	const exercises = [exercise("first", "b"), exercise("focused", "b"), { ...exercise("other"), createdAt: day }];
	const attempts = [{ ...answer("first", day, "partial"), cardId: "b" }];
	const plan = buildCoachPlan({ ...base, cards, exercises, attempts });
	assert.equal(plan.tasks[0]?.id, "focused");
	assert.equal(plan.mistakes, 1);
	assert.equal(plan.concepts[0]?.nextAt, 2 * day);
});

test("a short plan prioritizes corrected mistakes and allowlists public fields only", () => {
	const cards = ["a", "b", "c", "d", "e"].map(id => card(id));
	const newError = { ...card("z"), recordedAt: 3 * day, error: "Private error" };
	const exercises = [...cards.map(c => exercise(c.id, c.id)), {
		...exercise("quiz", "z"), kind: "quiz" as const, privateRubric: "Hidden rubric", choices: ["A", "B"], createdAt: 3 * day,
	}];
	const plan = buildCoachPlan({ ...base, cards: [...cards, newError], exercises });
	assert.equal(plan.tasks.length, 3);
	assert.equal(plan.tasks[0]?.cardId, "z");
	assert.equal(plan.tasks[0]?.notion, "z");
	assert.deepEqual(plan.tasks[0]?.choices, ["A", "B"]);
	assert.doesNotMatch(JSON.stringify(plan), /Hidden|Private|solution|explanation|privateRubric/);
});
