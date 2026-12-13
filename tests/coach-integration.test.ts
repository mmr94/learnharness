import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { CoachFeedback, CoachPlan } from "../src/core/coach.ts";
import type { AutomaticCardInput } from "../src/server/study/automatic-card-import.ts";
import type { StudyRuntime } from "../src/server/study/runtime.ts";

// Keep profile-backed modules out of the import graph until the sandbox exists.
const profile = mkdtempSync(join(tmpdir(), "lh-coach-integration-"));
process.env.LH_DATA_DIR = join(profile, "data");
process.env.LH_AUTH_FILE = join(profile, "auth.json");
after(() => rmSync(profile, { recursive: true, force: true }));
const directory = join(profile, "data", "study");
const { chatStore } = await import("../src/store/chats.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { createCoachRuntime } = await import("../src/server/study/coach-runtime.ts");
const { createCoachModels } = await import("../src/server/study/coach-models.ts");
const { createStudyHttpResponse } = await import("../src/server/study/http.ts");
const { microMessages } = await import("../src/server/study/micro-messages.ts");
const { microPreferences } = await import("../src/server/study/micro-preferences.ts");
const { createMicroReviewQueue } = await import("../src/server/study/micro-queue.ts");

function request(route: string, method = "GET", data?: unknown) {
	return new Request("http://localhost/api/study/" + route, {
		method, headers: { Origin: "http://localhost", "Content-Type": "application/json", "x-learnharness-study": "1" },
		body: JSON.stringify(data),
	});
}

test("saved lesson → verified exercise → spaced retry survives restart and respects consent and source removal", async () => {
	let now = Date.now();
	const cards = new Map<string, AutomaticCardInput>();
	const chat = chatStore.createChat("Résistances");
	const notion = "Loi d’Ohm", question = "Comment calculer R ?", answer = "R = U / I";
	const old = newUserMessage("Ancienne conversation");
	chatStore.saveMessages(chat.id, [old]);
	const queue = createMicroReviewQueue({
		directory, now: () => now, enabled: microPreferences.enabled, messages: microMessages,
		async analyze(messages) {
			assert.deepEqual(messages.map(m => m.text), [question, answer]);
			return [{ notion, question, answer, messageId: "m_answer" }];
		},
		async admit() {},
		async publish(card) { cards.set(card.id, card); },
		async activeCards() { return [...cards.values()]; },
	});
	const model = createFauxCore({});
	const { provider, id } = model.getModel();
	const ai = createCoachModels({
		directory: join(directory, "generation"), enabled: microPreferences.enabled, backgroundAllowed: () => true,
		authority: () => "local", onDisabled: microPreferences.onDisabled,
		inferenceDeps: {
			catalog: () => ({
				providers: [{ id: provider, keyPresent: true, envVar: "" }], defaults: null,
				models: [{ provider, id, name: "Offline", reasoning: false, input: ["text"], supportedLevels: ["off"], cost: null, maxTokens: 1024, contextWindow: 8192 }],
				slots: { cheap: { model: { provider, id } }, strong: null, vision: null },
				rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
			}),
			providerKeyPresent: () => true,
			engineForSpec: (_pin, background) => {
				assert.equal(background, true);
				return { model: model.getModel(), streamFn: model.streamSimple };
			},
		},
	});
	const submit = (value: Parameters<typeof fauxToolCall>[1]) =>
		fauxAssistantMessage([fauxToolCall("submit_result", value)], { stopReason: "toolUse" });
	const quiz = (volts: number) => submit({
		exercises: [{
			source: 0, kind: "quiz", prompt: `Quelle résistance sous ${volts} V et 2 A ?`,
			choices: [`${volts / 2} Ω`, `${volts * 2} Ω`], solution: `${volts / 2} Ω`,
			hint: "Partir de la loi d’Ohm.", explanation: `Il faut diviser ${volts} par deux.`,
		}],
		nextLesson: "Passer aux circuits en parallèle.",
	});
	const approve = () => submit({ approved: [0], lessonValid: true });
	model.setResponses([quiz(6), approve(), quiz(10), approve()]);
	function boot() {
		const coach = createCoachRuntime({
			directory, now: () => now, enabled: microPreferences.enabled, cards: queue.notions,
			readiness: async () => ({ duePropositions: 0, newAvailable: cards.size }),
			prepare: ai.prepareCoachExercises, grade: ai.gradeCoachAnswer,
		});
		const runtime = { ...coach, microPreferences, changed() {} } as unknown as StudyRuntime;
		const handle = createStudyHttpResponse({ getRuntime: () => runtime });
		const read = async <T>(req: Request): Promise<T> => {
			const res = await handle(req);
			assert.equal(res.status, 200, req.url);
			return res.json();
		};
		return {
			drain: coach.drain,
			plan: () => read<CoachPlan>(request("coach")),
			answer: (exerciseId: string, answer: string, assisted: boolean) =>
				read<CoachFeedback>(request("coach/answer", "POST", { exerciseId, answer, assisted })),
			enable: (enabled: boolean) => read(request("micro-preferences", "PUT", { enabled, expectedRevision: microPreferences.read().revision })),
		};
	}

	const first = boot();
	await first.enable(true);
	chatStore.saveMessages(chat.id, [old, newUserMessage(question), { ...fauxAssistantMessage(answer), id: "m_answer" }]);
	queue.enqueue(chat.id, 1);
	now += 120_000;
	await queue.drain();
	assert.equal(cards.size, 1);
	assert.equal((await queue.notions()).length, 1);
	await first.drain();
	const plan = await first.plan();
	assert.equal(plan.concepts.length, 1);
	assert.equal(model.state.callCount, 2, "one draft, then independent verification");
	assert.equal(plan.newAvailable, 1);
	assert.equal(plan.concepts[0]?.level, "new");
	const [initial] = plan.tasks;
	assert.ok(initial);
	assert.equal("solution" in initial || "explanation" in initial, false);
	const correction = await first.answer(initial.id, "12 Ω", true);
	assert.equal(correction.attempt.result, "incorrect");
	assert.equal(correction.solution, "3 Ω");
	assert.equal(correction.attempt.assisted, true);

	const restarted = boot();
	assert.deepEqual(await restarted.answer(initial.id, "12 Ω", true), correction);
	const fragile = await restarted.plan();
	assert.equal(fragile.concepts[0]?.attempts, 1);
	assert.equal(fragile.concepts[0]?.level, "fragile");
	assert.equal(fragile.tasks.length, 0);
	now = fragile.concepts[0]!.nextAt;
	await restarted.enable(false);
	await restarted.drain();
	assert.equal(model.state.callCount, 2);
	await restarted.enable(true);
	await restarted.drain();
	const [retry] = (await restarted.plan()).tasks;
	assert.ok(retry);
	assert.notEqual(retry.prompt, initial.prompt);
	assert.equal(model.state.callCount, 4);
	const success = await restarted.answer(retry.id, "5 Ω", false);
	assert.equal(success.attempt.result, "correct");
	const progressed = await boot().plan();
	assert.equal(progressed.concepts[0]?.attempts, 2);
	assert.equal(progressed.concepts[0]?.independent, 1);
	assert.equal(progressed.concepts[0]?.level, "developing");
	assert.equal(progressed.newAvailable, 1, "an application exercise does not grade an FSRS card");
	chatStore.deleteChat(chat.id);
	const removed = await boot().plan();
	assert.deepEqual(removed.concepts, []);
	assert.deepEqual(removed.tasks, []);
	assert.equal(removed.nextLesson, null);
	assert.equal(model.state.callCount, 4);
});
