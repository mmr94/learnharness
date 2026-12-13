import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { readCoachDraft, readCoachGrade } from "../src/agent/coach.ts";
import type { CoachCard, CoachExercise } from "../src/core/coach.ts";
import { createCoachModels } from "../src/server/study/coach-models.ts";

const card: CoachCard = { id: "private-token", notion: "Unités", question: "Quelle unité mesure la tension ?",
	answer: "Le volt.", chatId: "private-chat", messageId: "private-message", recordedAt: 1, error: "private-mistake" };
const quiz = { kind: "quiz", prompt: "Quel symbole désigne le volt ?", choices: ["A", "V"], hint: "Regarde l’initiale.",
	solution: "V", explanation: "Le symbole du volt est V." } as const;
const task: CoachExercise = { ...quiz, choices: [...quiz.choices], id: "private-task", cardId: card.id, createdAt: 1, notion: card.notion };
const nextLesson = "Choisir un appareil de mesure.";
const submit = (value: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall("submit_result", value)], { stopReason: "toolUse" });
const draft = () => submit({ exercises: [{ ...quiz, choices: [...quiz.choices], source: 0 }], nextLesson });

function fixture(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "lh-coach-models-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const faux = createFauxCore({});
	const { provider, id } = faux.getModel();
	const state = { allowed: true, enabled: true, owner: "initial" as string | null, thinking: undefined as "off" | undefined };
	const api = createCoachModels({
		directory, enabled: () => state.enabled, backgroundAllowed: () => state.allowed, authority: () => state.owner,
		inferenceDeps: {
			catalog: () => ({
				providers: [{ id: provider, keyPresent: true, envVar: "" }], defaults: null,
				models: [{ provider, id, name: "Offline", reasoning: false, input: ["text"], supportedLevels: ["off"], cost: null, maxTokens: 1024, contextWindow: 8192 }],
				slots: { cheap: { model: { provider, id }, thinkingLevel: state.thinking }, strong: null, vision: null },
				rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
			}),
			providerKeyPresent: () => true,
			engineForSpec: (_pin, background) => {
				assert.equal(background, true);
				return { model: faux.getModel(), streamFn: faux.streamSimple };
			},
		},
	});
	const controller = new AbortController();
	const run = (previous: CoachExercise[] = []) => api.prepareCoachExercises([card],
		[{ cardId: card.id, exerciseId: task.id, result: "incorrect", assisted: true, at: 1 }], controller.signal, previous);
	return { api, controller, run, state, faux };
}

test("examiner and verifier run in distinct contexts, without source identities or raw mistakes", async t => {
	const { run, faux } = fixture(t);
	const contexts: string[] = [];
	faux.setResponses([context => { contexts.push(JSON.stringify(context)); return draft(); },
		context => { contexts.push(JSON.stringify(context)); return submit({ approved: [0], lessonValid: true }); }]);
	const { exercises, nextLesson: proposed } = await run([{ ...task, prompt: "Ancien exercice" }]);
	assert.equal(faux.state.callCount, 2);
	assert.equal(exercises.length, 1);
	assert.equal(exercises[0]?.cardId, card.id);
	assert.equal(exercises[0]?.notion, card.notion);
	assert.equal(proposed, nextLesson);
	assert.match(contexts[0]!, /Ancien exercice/);
	assert.match(contexts[0]!, /incorrect/);
	assert.match(contexts[1]!, /independent examiner/);
	assert.doesNotMatch(contexts[1]!, /Ancien exercice/);
	assert.doesNotMatch(contexts.join(""), /private-/);
});

test("rejection, unknown exercise references and repeated prompts never publish a dependent lesson", async t => {
	const { run, faux } = fixture(t);
	faux.setResponses([draft(), submit({ approved: [], lessonValid: true }), draft(), submit({ approved: [1], lessonValid: true }), draft()]);
	assert.deepEqual(await run(), { exercises: [], nextLesson: null });
	await assert.rejects(run(), /unknown_exercise/);
	assert.deepEqual(await run([{ ...task, prompt: "  " + task.prompt.toUpperCase() }]), { exercises: [], nextLesson: null });
	assert.equal(faux.state.callCount, 5);
});

test("eight exercise formats validate the source, blanks, unique choices and hidden solution", () => {
	for (const kind of ["open", "cloze", "code", "scenario", "explain", "practice", "diagram", "quiz"]) {
		const exercise = { source: 0, kind, prompt: kind === "cloze" ? "Le symbole est ___." : quiz.prompt,
			solution: quiz.solution, hint: quiz.hint, explanation: quiz.explanation,
			...(kind === "quiz" ? { choices: quiz.choices } : {}), ...(kind === "diagram" ? { diagram: "Tension → ___" } : {}) };
		assert.equal(readCoachDraft({ exercises: [exercise] }, [card], []).exercises[0]?.kind, kind);
	}
	for (const override of [{ source: 1 }, { solution: "X" }, { hint: "V" }, { choices: ["V", "v"] },
		{ kind: "diagram" }, { kind: "open" }, { cardId: "foreign" }, { prompt: " " }]) {
		assert.throws(() => readCoachDraft({ exercises: [{ ...quiz, source: 0, ...override }] }, [card], []), /invalid/);
	}
});

test("lost consent, authority changes, cancellation and model changes stop publication", async t => {
	const { state, run, controller, faux } = fixture(t);
	state.enabled = false;
	await assert.rejects(run(), /automation_disabled/);
	state.enabled = true;
	state.allowed = false;
	await assert.rejects(run(), /background_consent/);
	state.allowed = true;
	state.owner = null;
	await assert.rejects(run(), /authority_unavailable/);
	state.owner = "initial";
	assert.equal(faux.state.callCount, 0);
	faux.setResponses([() => { state.owner = "changed"; return draft(); },
		() => { state.thinking = "off"; return draft(); },
		draft(), () => { state.enabled = false; return submit({ approved: [0], lessonValid: true }); }]);
	await assert.rejects(run(), /authority_unavailable/);
	await assert.rejects(run(), /model_changed/);
	await assert.rejects(run(), /automation_disabled/);
	controller.abort();
	await assert.rejects(run(), { name: "AbortError" });
	assert.equal(faux.state.callCount, 4);
});

test("free grading requires evidence in the submitted text and can abstain, quiz stays local", async t => {
	const { api, controller, faux } = fixture(t);
	const grade = { result: "correct", feedback: "Exact.", evidence: "Le volt" };
	await assert.rejects(api.gradeCoachAnswer(task, "V", controller.signal), /invalid_answer/);
	assert.equal(faux.state.callCount, 0);
	faux.setResponses([(_context, options) => {
		assert.equal(options?.timeoutMs, 15_000);
		assert.equal(options?.maxRetries, 0);
		return submit(grade);
	}]);
	const { choices: _, ...open } = task;
	assert.deepEqual(await api.gradeCoachAnswer({ ...open, kind: "open" }, "Le volt.", controller.signal),
		{ result: "correct", feedback: grade.feedback });
	assert.throws(() => readCoachGrade(grade, "Ampère"), /unsupported_grade/);
	const uncertain = { result: "ungraded", feedback: "Précise l’unité." };
	assert.deepEqual(readCoachGrade(uncertain, "?"), uncertain);
});
