import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AssistantMessage, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { readMicroReviewResult } from "../src/agent/micro-review.ts";
import type { ModelCatalogResponse } from "../src/core/contracts/models.ts";
import { createMicroReviewAnalysis } from "../src/server/study/micro-analysis.ts";

const messages = [
	{ id: "private-user-id", role: "user", text: "Je dirais en ampères." },
	{ id: "private-tutor-id", role: "assistant", text: "Non, la tension se mesure en volts. L’intensité se mesure en ampères." },
	{ id: "later-user-id", role: "user", text: "En volts !" },
];
const card = { notion: "Tension", question: "Quelle unité mesure la tension ?", answer: "Le volt.",
	source: 1, quote: "la tension se mesure en volts", mistake: { source: 0, quote: "en ampères" } };
const model = { provider: "offline", id: "economical" };

function fixture(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "lh-micro-analysis-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const catalog: ModelCatalogResponse = {
		providers: [{ id: model.provider, envVar: "", keyPresent: true }],
		models: [{ ...model, name: "Offline", reasoning: false, input: ["text"], supportedLevels: ["off"], cost: null, contextWindow: 8192, maxTokens: 1024 }],
		defaults: null, slots: { cheap: { model }, strong: { model: { ...model, id: "strong" } }, vision: null },
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
	};
	const calls: { context: TranscriptContext; background: boolean; options?: SimpleStreamOptions }[] = [];
	const controller = new AbortController();
	const state = { allowed: true, beforeResult: () => {}, stopReason: "toolUse" as "toolUse" | "length", cards: [card] };
	const api = createMicroReviewAnalysis({
		directory, backgroundAllowed: () => state.allowed,
		inferenceDeps: {
			catalog: () => catalog, providerKeyPresent: () => true,
			engineForSpec: (pin, background) => ({
				model: { ...pin, api: "fixture" } as never, level: "off",
				streamFn: (_model, context, options) => {
					const stream = new AssistantMessageEventStream();
					calls.push({ context, background, options });
					state.beforeResult();
					const message: AssistantMessage = {
						role: "assistant", api: "fixture" as never, provider: pin.provider, model: pin.id, timestamp: 1, stopReason: state.stopReason,
						usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						content: [{ type: "toolCall", name: "submit_result", id: "result", arguments: { cards: state.cards } }],
					};
					stream.push({ type: "done", reason: state.stopReason, message });
					stream.end(message);
					return stream;
				},
			}),
		},
	});
	return { api, controller, catalog, state, calls, directory, run: () => api.analyzeMicroReview(messages, controller.signal) };
}

test("one economical background call creates sourced cards and logs only usage", async t => {
	const f = fixture(t);
	assert.deepEqual(await f.run(), [{ notion: card.notion, question: card.question, answer: card.answer,
		messageId: messages[1]!.id, error: "en ampères", errorMessageId: messages[0]!.id }]);
	assert.equal(f.calls.length, 1);
	const call = f.calls[0]!;
	assert.equal(call.background, true);
	assert.equal(call.options?.maxTokens, 1024);
	assert.equal(call.options?.maxRetries, 0);
	assert.equal(call.options?.timeoutMs, 120_000);
	assert.doesNotMatch(JSON.stringify(call.context), /private-tutor-id|private-user-id/);
	assert.match(JSON.stringify(call.context), /la tension se mesure/);
	const ledger = readFileSync(join(f.directory, "usage.jsonl"), "utf8");
	assert.match(ledger, /economical/);
	assert.doesNotMatch(ledger, /ampères|tension|private-tutor-id/);
});

test("revoked authority after model selection prevents dispatch", async t => {
	const f = fixture(t);
	await assert.rejects(f.api.analyzeMicroReview(messages, f.controller.signal, () => {
		throw new Error("account revoked");
	}), /account revoked/);
	assert.equal(f.calls.length, 0);
});

test("empty, learner-only and ungrounded discussions create no cards", async t => {
	const f = fixture(t);
	assert.deepEqual(await f.api.analyzeMicroReview([], f.controller.signal), []);
	assert.deepEqual(await f.api.analyzeMicroReview(messages.slice(0, 1), f.controller.signal), []);
	assert.equal(f.calls.length, 0);
	f.state.cards = [];
	assert.deepEqual(await f.run(), []);
	assert.equal(f.calls.length, 1);
});

test("rejects foreign evidence, invented or later errors, extra metadata and duplicate questions", () => {
	for (const bad of [{ source: 9 }, { source: 0, quote: "en ampères" }, { quote: "invented" },
		{ mistake: { source: 2, quote: "volts" } }, { mistake: { source: 0, quote: "en watts" } },
		{ mistake: { source: 1, quote: "Non" } }, { mastery: true }, { question: " " }]) {
		assert.throws(() => readMicroReviewResult({ cards: [{ ...card, ...bad }] }, messages), /micro_review_invalid/);
	}
	assert.throws(() => readMicroReviewResult({ cards: [card, { ...card, question: card.question.toUpperCase() }] }, messages), /invalid_card/);
});

test("structured quiz feedback and the question cannot be mistaken for the learner's own answer", () => {
	const question = { question: "Volts ou ampères ?", learnerAnswer: 'En "watts"\npeut-être', feedback: "Erreur, pas en ampères" };
	const quiz = [{ ...messages[0]!, text: JSON.stringify(question) }, messages[1]!];
	assert.throws(() => readMicroReviewResult({ cards: [card] }, quiz), /invalid_mistake/);
	const answer = { ...card, mistake: { source: 0, quote: question.learnerAnswer } };
	assert.equal(readMicroReviewResult({ cards: [answer] }, quiz)[0]?.error, question.learnerAnswer);
});

test("card formatting preserves code indentation and includes no assessment without a mistake", () => {
	const question = "    print(x)\n\nWhat does this print if x = 5?";
	const answer = "    5";
	const source = [{ id: "code", role: "assistant", text: "If x = 5, print(x) prints 5." }];
	const submitted = { cards: [{ notion: "Python", question, answer, source: 0, quote: "print(x) prints 5" }] };
	assert.deepEqual(readMicroReviewResult(submitted, source), [{ notion: "Python", question, answer, messageId: "code" }]);
});

test("unavailable cheap model, revoked consent and malformed sources never fall back to another model", async t => {
	const f = fixture(t);
	await assert.rejects(f.api.analyzeMicroReview([messages[1]!, messages[1]!], f.controller.signal), /invalid_source/);
	await assert.rejects(f.api.analyzeMicroReview([{ ...messages[1]!, text: "é".repeat(66_000) }], f.controller.signal), /source_too_large/);
	f.state.allowed = false;
	await assert.rejects(f.run(), /background_consent_required/);
	await assert.rejects(f.api.checkMicroReviewAdmission(f.controller.signal), /background_consent_required/);
	f.state.allowed = true;
	f.catalog.providers[0]!.keyPresent = false;
	await assert.rejects(f.run(), /provider_required/);
	f.catalog.slots.cheap = null;
	await assert.rejects(f.run(), /model_required/);
	assert.equal(f.calls.length, 0);
});

test("responses cannot be published after cancellation, consent revocation, model change or truncation", async t => {
	const f = fixture(t);
	f.state.stopReason = "length";
	await assert.rejects(f.run(), /incomplete/);
	f.state.stopReason = "toolUse";
	f.state.beforeResult = () => { f.state.allowed = false; };
	await assert.rejects(f.run(), /background_consent_required/);
	f.state.allowed = true;
	f.state.beforeResult = () => { f.catalog.slots.cheap = { model, thinkingLevel: "off" }; };
	await assert.rejects(f.run(), /model_changed/);
	f.state.beforeResult = () => f.controller.abort();
	await assert.rejects(f.run(), { name: "AbortError" });
	assert.equal(f.calls.length, 4);
});
