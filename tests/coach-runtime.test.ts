import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { CoachCard, CoachExercise } from "../src/core/coach.ts";
import { createCoachRuntime } from "../src/server/study/coach-runtime.ts";
import { createCoachStore } from "../src/store/coach.ts";

const DAY = 86_400_000;
function fixture(t: TestContext, count = 1) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-coach-runtime-"));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	let time = Date.UTC(2026, 11, 1);
	const cards = Array.from({ length: count }, (_, i): CoachCard => ({
		id: "card" + i, notion: "Concept " + i, question: "Why?", answer: "Because",
		chatId: "chat", messageId: "message" + i, recordedAt: time,
	}));
	const batches: string[][] = [];
	const deps: Parameters<typeof createCoachRuntime>[0] = {
		directory, enabled: () => true, cards: async () => cards, now: () => time,
		readiness: async () => ({ duePropositions: 2, newAvailable: 1 }),
		prepare: async batch => {
			batches.push(batch.map(c => c.id));
			return { exercises: batch.map((c): CoachExercise => ({
				id: c.id + "_" + batches.length, cardId: c.id, notion: c.notion, kind: "open", prompt: "Explain " + batches.length,
				hint: "Hint", solution: "Because", explanation: "Explanation", createdAt: time,
			})), nextLesson: "Next steps" };
		},
		grade: async () => ({ result: "correct", feedback: "Correct" }),
	};
	return { deps, cards, batches, advance: (delta: number) => { time += delta; }, store: createCoachStore(directory) };
}

test("per-profile reservations survive restarts and let later concepts through after model rejection", async t => {
	const { deps, store, batches, advance } = fixture(t, 15);
	const prepare = deps.prepare;
	deps.prepare = async (...args) => {
		const batch = await prepare(...args);
		if (batches.length === 1) throw new Error("model rejected first batch");
		return batch;
	};
	await createCoachRuntime(deps).drain();
	assert.equal(store.read().failures, 1);
	for (let i = 0; i < 6; i++) await createCoachRuntime(deps).drain();
	assert.equal(batches.length, 4);
	assert.equal(new Set(batches.flat()).size, 12);
	assert.equal(store.read().exercises.length, 9);
	advance(DAY);
	await createCoachRuntime(deps).drain();
	assert.equal(batches.length, 5);
	assert.equal(store.read().budget.used, 1);
});

test("concurrent answer, conflicting replay and withheld grade never debit twice or schedule immediate rework", async t => {
	const { deps, advance, batches, store } = fixture(t);
	deps.grade = async () => { throw new Error("offline"); };
	const service = createCoachRuntime(deps);
	await service.drain();
	const exerciseId = (await service.getCoachPlan()).tasks[0]!.id;
	const input = { exerciseId, answer: "A private answer", assisted: true };
	const first = service.submitCoachAnswer(input);
	const same = service.submitCoachAnswer(input);
	await assert.rejects(service.submitCoachAnswer({ ...input, assisted: false }), { code: "conflict" });
	const result = await first;
	assert.deepEqual(await same, result);
	assert.equal(result.attempt.result, "ungraded");
	assert.equal(store.read().budget.graded, 1);
	assert.doesNotMatch(JSON.stringify(store.read()), /private answer/);
	await service.drain();
	assert.equal(batches.length, 1);
	assert.equal((await service.getCoachPlan()).concepts[0]!.level, "new");
	advance(DAY);
	await service.drain();
	assert.equal(batches.length, 2);
});

test("prepared quizzes stay locally usable after opt-out and budget exhaustion, without revealing removed sources", async t => {
	const { deps, cards, store } = fixture(t);
	const prepare = deps.prepare;
	deps.prepare = async (...args) => {
		const result = await prepare(...args);
		Object.assign(result.exercises[0]!, { kind: "quiz", choices: ["Because", "Otherwise"] });
		return result;
	};
	const service = createCoachRuntime(deps);
	await service.drain();
	store.update(s => { s.budget.graded = 12; });
	assert.deepEqual(await service.getCoachReminder(), { notion: "Concept 0" });
	assert.deepEqual((await service.getCoachContinuity())[0]?.chatIds, ["chat"]);
	deps.enabled = () => false;
	assert.equal(await service.getCoachReminder(), null);
	assert.deepEqual(await service.getCoachContinuity(), []);
	const exerciseId = (await service.getCoachPlan()).tasks[0]!.id;
	const input = { exerciseId, answer: "Because", assisted: false };
	await assert.rejects(service.submitCoachAnswer({ ...input, answer: "forged" }), { code: "invalid_input" });
	assert.equal((await service.submitCoachAnswer(input)).attempt.result, "correct");
	assert.equal(store.read().budget.graded, 12);
	cards[0]!.answer = "Edited";
	await assert.rejects(service.submitCoachAnswer(input), { code: "not_found" });
	assert.equal((await service.getCoachPlan()).nextLesson, null);
});

test("repeated observations preserve scores and deadlines without reviving old receipts or lessons", async t => {
	const { deps, cards, advance } = fixture(t);
	const service = createCoachRuntime(deps);
	await service.drain();
	const exerciseId = (await service.getCoachPlan()).tasks[0]!.id;
	const input = { exerciseId, answer: "Because", assisted: false };
	await service.submitCoachAnswer(input);
	const before = (await service.getCoachPlan()).concepts[0]!;
	assert.equal(before.independent, 1);
	advance(DAY);
	Object.assign(cards[0]!, { chatId: "other", messageId: "repeat", recordedAt: deps.now!() });
	const resumed = createCoachRuntime(deps);
	assert.deepEqual((await resumed.getCoachPlan()).concepts[0], before);
	assert.equal((await resumed.getCoachPlan()).nextLesson, null);
	await assert.rejects(resumed.submitCoachAnswer(input), { code: "not_found" });
	cards[0]!.error = "A new mistake";
	const revised = (await resumed.getCoachPlan()).concepts[0]!;
	assert.equal(revised.level, "fragile");
	assert.equal(revised.independent, 1);
	cards[0]!.answer = "Changed";
	assert.equal((await resumed.getCoachPlan()).concepts[0]!.attempts, 0);
	cards.length = 0;
	assert.deepEqual((await resumed.getCoachPlan()).concepts, []);
});

test("a stale authority or a source edit during generation discards the batch", async t => {
	const { deps, cards, store, advance } = fixture(t);
	const prepare = deps.prepare;
	let owner = "owner";
	deps.authority = () => owner;
	deps.prepare = async (...args) => {
		const result = await prepare(...args);
		owner = "revoked";
		return result;
	};
	await createCoachRuntime(deps).drain();
	assert.equal(store.read().exercises.length, 0);
	assert.ok(store.read().nextRun > deps.now!());
	advance(DAY);
	deps.prepare = async (...args) => {
		const result = await prepare(...args);
		cards[0]!.question = "Changed after launch";
		return result;
	};
	await createCoachRuntime(deps).drain();
	assert.equal(store.read().exercises.length, 0);
});
