import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { FlashcardsPluginHost } from "../src/server/study/flashcards.ts";

// Bind profile-backed modules only to disposable data.
const profile = mkdtempSync(join(tmpdir(), "lh-micro-quiz-"));
const data = join(profile, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = join(profile, "auth.json");
after(() => rmSync(profile, { recursive: true, force: true }));

const { createVariantPreparation } = await import("../src/server/study/variant-models.ts");
const { createAutomaticCardImporter } = await import("../src/server/study/automatic-card-import.ts");
const { createFlashcardsAdapter } = await import("../src/server/study/flashcards.ts");
const { createShortReviewService } = await import("../src/server/study/review.ts");

const question = "Comment calculer la durée totale de deux transmissions successives ?";
const answer = "On additionne les durées des deux transmissions.";
const notion = "Délais successifs";
const quiz = {
	prompt: "Le trajet de A à B prend 2 ms et celui de B à C prend 3 ms. Quel est le délai total ?",
	correct: "5 ms", distractors: ["6 ms", "1 ms"],
	hint: "Le deuxième trajet commence à la fin du premier.",
	explanation: "Les délais se cumulent, donc 2 ms + 3 ms = 5 ms.",
	diagram: { kind: "flow", labels: ["A", "B", "C"] },
};
const explanation = "Le second trajet suit le premier, donc la somme des durées donne 5 ms.";
const start = { budgetMinutes: 3, requestId: "quiz_start" } as const;

function assertUnanswered(session: unknown) {
	const publicView = JSON.stringify(session);
	assert.doesNotMatch(publicView, /"correctIndex"|"selectedIndex"|"correctValue"|"enteredValue"|"isCorrect"|"solution"|"explanation"|"answer"|"contentHash"|"propositionName"/);
	for (const text of [quiz.explanation, explanation, answer]) assert(!publicView.includes(text));
}

async function nativeProfile(t: TestContext, root: string, enabled = true) {
	const { activate } = createRequire(import.meta.url)("../plugins/flashcards/src/backend.cjs");
	const handlers = new Map<string, (input: unknown) => unknown>();
	const controller = new AbortController();
	const cleanups: Array<() => void> = [];
	t.after(() => { cleanups.reverse().forEach(stop => stop()); controller.abort(); });
	activate({
		dataDirectory: join(root, "core-plugin-data", "flashcards"), signal: controller.signal,
		learning: { graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }) },
		workers: { register: () => () => {}, list: () => [] }, events: { emit() {} },
		handle(operation: string, handler: (input: unknown) => unknown) { handlers.set(operation, handler); },
		cleanup(stop: () => void) { cleanups.push(stop); },
	});
	const host: FlashcardsPluginHost = { async call(plugin, operation, input) {
		assert.equal(plugin, "flashcards");
		const handler = handlers.get(operation);
		assert(handler, operation);
		return handler(input);
	} };
	const flashcards = createFlashcardsAdapter({ getHost: () => host });
	await createAutomaticCardImporter(async () => host)({
		id: "delays", chatId: "lesson", messageId: "m_transmission", notion, question, answer,
	});
	const directory = join(root, "study");
	const faux = createFauxCore({});
	const { provider, id } = faux.getModel();
	const prompts: string[] = [];
	function submissions(...results: Parameters<typeof fauxToolCall>[1][]) {
		faux.setResponses(results.map(result => context => {
			prompts.push(JSON.stringify(context.messages));
			return fauxAssistantMessage([fauxToolCall("submit_result", result)], { stopReason: "toolUse" });
		}));
	}
	submissions({ items: [{ source: 0, quiz }] }, { items: [{ source: 0, correct: quiz.correct, explanation }] });
	const prepareQuizzes = t.mock.fn(createVariantPreparation({
		directory, flashcards, enabled: () => enabled, authority: () => "local", backgroundAllowed: () => true,
		inferenceDeps: {
			catalog: () => ({
				providers: [{ id: provider, keyPresent: true, envVar: "" }], defaults: null,
				models: [{ provider, id, name: "Offline", reasoning: false, input: ["text"], supportedLevels: ["off"], cost: null, maxTokens: 1024, contextWindow: 8192 }],
				slots: { cheap: { model: { provider, id } }, strong: null, vision: null },
				rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
			}),
			providerKeyPresent: () => true,
			engineForSpec: () => ({ model: faux.getModel(), streamFn: faux.streamSimple }),
		},
	}));
	let now = Date.now();
	const service = createShortReviewService({ directory: join(directory, "reviews"), flashcards, prepareQuizzes, now: () => now });
	async function begin(prompt = quiz.prompt, requestId: string = start.requestId) {
		const input = { ...start, requestId };
		const index = prepareQuizzes.mock.callCount();
		const session = await service.start(input);
		assertUnanswered(session);
		assert.equal((await service.start(input)).id, session.id);
		assert.equal(prepareQuizzes.mock.callCount(), index + 1);
		// Generation runs outside the service queue. Wait for this specific job,
		// then read its durable session without relying on wall-clock delays.
		const batch = await prepareQuizzes.mock.calls[index]!.result;
		if (enabled) assert.equal(Object.values(batch ?? {})[0]?.prompt, prompt);
		return service.get(session.id);
	}
	return { flashcards, host, service, begin, submissions, prompts, calls: () => faux.state.callCount, advance: (ms: number) => { now += ms; } };
}

test("a missed calculation followed by Easy keeps its native due date but prompts both passes to reinforce", async t => {
	const { service, begin, submissions, flashcards, prompts, calls, advance } = await nativeProfile(t, join(profile, "adaptive"));
	const numeric = { kind: "numeric", unit: "ms", prompt: "Une liaison prend 2 ms puis la suivante 3,5 ms. Quelle durée au total ?",
		correct: "5.5", hint: "Les deux transmissions se suivent.", explanation: "Les deux durées se cumulent." };
	const explain = { kind: "explain", prompt: "Pourquoi retenir le trajet le plus long ne suffit-il pas pour deux trajets successifs ?",
		correct: "Le second ne commence qu’après le premier.", hint: "Trace la chronologie.", explanation: "Les trajets ne se recouvrent pas." };
	const solution = "Il faut compter les deux étapes car elles se déroulent l’une après l’autre.";
	submissions(
		{ items: [{ source: 0, quiz: numeric }] },
		{ items: [{ source: 0, correct: "5,50", explanation: "La somme de 2 ms et de 3,5 ms vaut 5,5 ms." }] },
		{ items: [{ source: 0, quiz: explain }] },
		{ items: [{ source: 0, correct: solution, explanation: "Les délais s’additionnent." }] },
	);
	let session = await begin(numeric.prompt);
	session = await service.act(session.id, { action: "next", expectedRevision: session.revision, requestId: "numeric_next" });
	assertUnanswered(session);
	assert.equal(session.current?.quiz?.level, "apply");
	assert.equal(session.current?.quiz?.kind, "numeric");
	session = await service.act(session.id, { action: "reveal", value: "7,125", expectedRevision: session.revision, requestId: "numeric_reveal" });
	assert.equal(session.current?.quiz?.isCorrect, false);
	session = await service.act(session.id, { action: "rate", rating: 4, expectedRevision: session.revision, requestId: "numeric_easy" });
	assert.equal(session.counts.easy, 1);
	await service.act(session.id, { action: "finish", expectedRevision: session.revision, requestId: "numeric_finish" });
	const { schedule } = (await flashcards.getState()).propositions[0]!;
	assert.equal(schedule.reps, 1);
	assert.deepEqual(await flashcards.previewQuizSources(), []);
	advance(schedule.due - Date.now());
	t.mock.method(Date, "now", () => schedule.due);
	session = await begin(explain.prompt, "reinforce_start");
	session = await service.act(session.id, { action: "next", expectedRevision: session.revision, requestId: "reinforce_next" });
	assertUnanswered(session);
	assert.equal(session.current?.quiz?.level, "reinforce");
	assert.equal(session.current?.quiz?.kind, "explain");
	session = await service.act(session.id, { action: "reveal", expectedRevision: session.revision, requestId: "reinforce_reveal" });
	assert.equal(session.current?.quiz?.solution, solution);
	assert.equal(session.current?.quiz?.isCorrect, undefined);
	assert.deepEqual((await flashcards.getState()).propositions[0]!.schedule, schedule);
	assert.equal(calls(), 4);
	for (const [index, prompt] of prompts.entries()) {
		assert.ok(prompt.includes(index < 2 ? "apply" : "reinforce"));
		if (index >= 2) assert.ok(prompt.includes(numeric.prompt), "the previous question remains available for deduplication");
		assert.doesNotMatch(prompt, /7,125|quizCorrect|rating|schedule|contentHash|numeric_easy/);
	}
	assert.ok(!prompts[1]!.includes(numeric.correct) && !prompts[3]!.includes(explain.correct), "the verifier solves both tasks blind");
});

test("on-demand practice shows only checked choices, preserves them across pause and requires an explicit native rating", async t => {
	const { service, begin, prompts, calls, flashcards, advance } = await nativeProfile(t, data);
	assert.equal(calls(), 0);
	let session = await begin();
	assert.equal(calls(), 2);
	assert(prompts[0]?.includes(question) && prompts[0].includes(answer));
	assert(prompts[1]?.includes(quiz.prompt) && !prompts[1].includes(quiz.explanation));
	assertUnanswered(session);
	assert(!JSON.stringify(session).includes(quiz.prompt));
	session = await service.act(session.id, { action: "next", expectedRevision: session.revision, requestId: "quiz_next" });
	const current = session.current;
	assert(current?.quiz);
	assert.equal(current.question, quiz.prompt);
	assert.equal(current.quiz.hint, quiz.hint);
	assert.deepEqual(current.quiz.diagram?.labels.map(label => label[2]), quiz.diagram.labels);
	assert.deepEqual(current.quiz.choices.toSorted(), [quiz.correct, ...quiz.distractors].sort());
	assertUnanswered(session);
	session = await service.act(session.id, { action: "pause", expectedRevision: session.revision, requestId: "quiz_pause" });
	assert.equal(session.status, "paused");
	advance(300_000);
	session = await service.act(session.id, { action: "resume", expectedRevision: session.revision, requestId: "quiz_resume" });
	assert.deepEqual(session.current, current);
	assertUnanswered(session);
	const choice = current.quiz.choices.indexOf(quiz.distractors[0]!);
	session = await service.act(session.id, { action: "reveal", choice, expectedRevision: session.revision, requestId: "quiz_reveal" });
	assert.equal(session.current?.answer, answer);
	assert.deepEqual(session.current?.quiz, { ...current.quiz, selectedIndex: choice,
		correctIndex: current.quiz.choices.indexOf(quiz.correct), explanation });
	assert.equal(session.counts.reviewed, 0);
	assert.equal((await flashcards.getState()).propositions[0]?.schedule.reps, 0);
	const grade = { action: "rate", rating: 2, expectedRevision: session.revision, requestId: "quiz_hard" } as const;
	session = await service.act(session.id, grade);
	assert.equal(session.counts.hard, 1);
	await service.act(session.id, grade);
	assert.equal((await flashcards.getState()).propositions[0]?.schedule.reps, 1);
	assert.equal(calls(), 2, "resume, correction and rating are local");
});

test("a prepared quiz cannot follow a card edit or cross into another profile with the original content", async t => {
	const owner = await nativeProfile(t, join(profile, "owner"));
	const neighbor = await nativeProfile(t, join(profile, "neighbor"), false);
	const session = await owner.begin();
	assert.equal(owner.calls(), 2);
	const [card] = (await owner.flashcards.getState()).propositions;
	assert(card?.cues[0]);
	await owner.host.call("flashcards", "save-cue", {
		propositionId: card.id, cueId: card.cues[0].id, version: card.version, question, answer: "Additionner les temps de trajet.",
	});
	const other = await neighbor.begin();
	for (const [service, state] of [[owner.service, session], [neighbor.service, other]] as const) {
		const result = await service.act(state.id, { action: "next", expectedRevision: state.revision, requestId: "quiz_next" });
		assert.equal(result.current?.question, question);
		assert.equal(result.current.quiz, undefined);
		assert.equal(result.current.answer, undefined);
	}
	assert.equal(neighbor.calls(), 0);
});
