import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { AutomaticCardInput } from "../src/server/study/automatic-card-import.ts";
import type { FlashcardsPluginHost } from "../src/server/study/flashcards.ts";

const profile = mkdtempSync(join(tmpdir(), "lh-micro-flow-"));
process.env.LH_DATA_DIR = join(profile, "data");
process.env.LH_AUTH_FILE = join(profile, "auth.json");
after(() => rmSync(profile, { recursive: true, force: true }));

// Bind every filesystem-backed singleton to the disposable profile first.
const { chatStore } = await import("../src/store/chats.ts");
const { newThinkingMessage } = await import("../src/core/native-messages.ts");
const { microMessages } = await import("../src/server/study/micro-messages.ts");
const { microPreferences } = await import("../src/server/study/micro-preferences.ts");
const { createMicroReviewAnalysis } = await import("../src/server/study/micro-analysis.ts");
const { createMicroReviewQueue } = await import("../src/server/study/micro-queue.ts");
const { createAutomaticCardImporter } = await import("../src/server/study/automatic-card-import.ts");
const { createFlashcardsAdapter } = await import("../src/server/study/flashcards.ts");
const { createShortReviewService } = await import("../src/server/study/review.ts");

function nativeHost(t: TestContext): FlashcardsPluginHost {
	const { activate } = createRequire(import.meta.url)("../plugins/flashcards/src/backend.cjs");
	const handlers = new Map<string, (input: unknown) => unknown>();
	const controller = new AbortController();
	const cleanups: Array<() => void> = [];
	t.after(() => { cleanups.reverse().forEach(stop => stop()); controller.abort(); });
	activate({
		dataDirectory: join(profile, "data", "core-plugin-data", "flashcards"), signal: controller.signal,
		learning: { graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }) },
		workers: { register: () => () => {}, list: () => [] }, events: { emit() {} },
		handle(operation: string, handler: (input: unknown) => unknown) { handlers.set(operation, handler); },
		cleanup(stop: () => void) { cleanups.push(stop); },
	});
	return { async call(plugin, operation, input) {
		assert.equal(plugin, "flashcards");
		const handler = handlers.get(operation);
		assert(handler, operation);
		return handler(input);
	} };
}

test("short practice → automatic recall → FSRS survives a lost import receipt without a second inference", async t => {
	const directory = join(profile, "data", "study");
	const host = nativeHost(t);
	const flashcards = createFlashcardsAdapter({ getHost: () => host });
	const publish = createAutomaticCardImporter(async () => host);
	const faux = createFauxCore({});
	const { provider, id } = faux.getModel();
	const question = "Comment calculer la résistance à partir de la tension et de l’intensité ?";
	const answer = "On divise la tension par l’intensité.";
	const mistake = "Je multiplie les deux.";
	faux.setResponses([fauxAssistantMessage([fauxToolCall("submit_result", { cards: [{
		notion: "Loi d’Ohm", question, answer, source: 1, quote: answer, mistake: { source: 0, quote: mistake },
	}] })], { stopReason: "toolUse" })]);
	const analysis = createMicroReviewAnalysis({
		directory: join(directory, "generation"), backgroundAllowed: () => true,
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
				return { model: faux.getModel(), streamFn: faux.streamSimple };
			},
		},
	});
	let now = Date.now(), imports = 0;
	const boot = () => createMicroReviewQueue({
		directory, now: () => now, messages: microMessages, enabled: microPreferences.enabled,
		admit: analysis.checkMicroReviewAdmission, analyze: analysis.analyzeMicroReview,
		activeCards: () => host.call("flashcards", "list-automatic-cards") as Promise<AutomaticCardInput[]>,
		async publish(input) {
			await publish(input);
			if (++imports === 1) throw new Error("Lost acknowledgement after durable import");
		},
	});
	const exercise = chatStore.createChat("Exercice de résistance", "practice");
	const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]): LhMessage => ({
		...fauxAssistantMessage([fauxToolCall(name, args, { id: name })], { stopReason: "toolUse" }), id: "m_" + name,
	});
	const ack = (name: string): LhMessage => ({
		role: "toolResult", id: "ack_" + name, toolCallId: name, toolName: name, isError: false, timestamp: now,
		content: [{ type: "text", text: "OK" }],
	});
	const pose = [tool("problem", { statement: "Résistance sous 6 V et 2 A ?", mode: "recall", modelSolution: answer }), ack("problem")];
	chatStore.saveMessages(exercise.id, pose);
	const queue = boot();
	microPreferences.update(microPreferences.read().revision, true);
	const attempt = [...pose, newThinkingMessage("problem", mistake)];
	chatStore.saveMessages(exercise.id, attempt);
	queue.enqueue(exercise.id, pose.length);
	now += 180_000;
	await queue.drain();
	assert.equal(faux.state.callCount, 0, "an unanswered attempt cannot be turned into a fact");
	chatStore.saveMessages(exercise.id, [...attempt,
		tool("conclude", { outcome: "surrendered", verdict: "Il faut diviser, pas multiplier." }), ack("conclude")]);
	queue.enqueue(exercise.id, attempt.length);
	await queue.drain();
	assert.equal(faux.state.callCount, 0);
	assert.equal(queue.status().pending, 1);
	now += 120_000;
	await queue.drain();
	assert.equal(faux.state.callCount, 1);
	assert.equal(imports, 1);
	assert.equal(queue.status().pending, 1);
	assert.equal((await flashcards.readiness()).newAvailable, 1);

	// Review the already committed card before the interrupted queue is restarted.
	const service = createShortReviewService({ directory: join(directory, "reviews"), flashcards, runtimeId: "practice_flow" });
	let session = await service.start({ budgetMinutes: 3, requestId: "micro_start" });
	session = await service.act(session.id, { action: "next", expectedRevision: session.revision, requestId: "micro_next" });
	assert.equal(session.current?.question, question);
	assert.equal(session.current?.answer, undefined);
	session = await service.act(session.id, { action: "reveal", expectedRevision: session.revision, requestId: "micro_reveal" });
	assert.equal(session.current?.answer, answer);
	session = await service.act(session.id, { action: "rate", rating: 3, expectedRevision: session.revision, requestId: "micro_good" });
	assert.equal(session.counts.good, 1);
	const graded = await flashcards.getState();
	assert.equal(graded.propositions[0]?.schedule.reps, 1);
	assert.equal(graded.decks[0]?.name, "Révisions automatiques");
	assert.ok((await flashcards.readiness()).nextDue);

	now += 60_000;
	const recovered = boot();
	await recovered.drain();
	assert.equal(imports, 2);
	assert.equal(recovered.status().pending, 0);
	const notions = await recovered.notions();
	assert.equal(notions.length, 1);
	assert.equal(notions[0]?.chatId, exercise.id);
	assert.equal(notions[0]?.messageId, "m_conclude");
	assert.equal(notions[0]?.error, mistake);
	assert.equal(faux.state.callCount, 1);
	assert.deepEqual(await flashcards.getState(), graded);
});
