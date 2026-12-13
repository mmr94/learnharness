import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { newThinkingMessage, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-micro-messages-"));
process.env.LH_DATA_DIR = path.join(home, "data");
process.env.LH_AUTH_FILE = path.join(home, "auth.json");
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { chatStore } = await import("../src/store/chats.ts");
const { microMessages } = await import("../src/server/study/micro-messages.ts");

function call(name: string, args: Parameters<typeof fauxToolCall>[1], id = name): LhMessage {
	return { ...fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }), id: "m_" + id };
}
function result(name: string, details: unknown = null): LhMessage {
	return { id: "result_" + name, role: "toolResult", toolCallId: name, toolName: name,
		isError: false, timestamp: 1, details, content: [{ type: "text", text: "PRIVATE-RAW-TOOL" }] } as LhMessage;
}

test("a new answer uses its own question without replaying the old lesson or leaking pending answers", () => {
	const { id } = chatStore.createChat("Fixture");
	const question = "Que compare une tension ?";
	const quiz = call("quiz", { nodeId: "voltage", type: "check", question,
		options: [{ label: "Deux potentiels" }, { label: "Deux courants" }],
		explanation: "SECRET-COMMITMENT", correctAnswer: "Deux potentiels" });
	const answer = result("quiz", { kind: "quiz", questionText: question, answers: [{ label: "Deux courants", hidden: "PRIVATE" }],
		correct: false, explanation: "Une différence de potentiel.", answeredAt: new Date().toISOString() });
	const history = [newUserMessage("Ancienne leçon"), quiz];
	chatStore.saveMessages(id, history);
	assert.deepEqual(microMessages(id, 1), []);
	const feedback = call("send_to_user", { message: "La tension se mesure en volts." });
	chatStore.saveMessages(id, [...history, answer, feedback]);
	assert.deepEqual(microMessages(id, 2), [
		{ role: "user", id: answer.id, text: JSON.stringify({ question, learnerAnswer: "Deux courants", result: "incorrect", feedback: "Une différence de potentiel." }) },
		{ role: "assistant", id: feedback.id, text: "La tension se mesure en volts." },
	]);
	chatStore.saveMessages(id, [...history, { ...answer, isError: true } as LhMessage, feedback, { ...result("send_to_user"), isError: true } as LhMessage]);
	assert.deepEqual(microMessages(id, 2), []);
	chatStore.deleteChat(id);
	assert.equal(microMessages(id, 2), null);
});

test("practice preserves the learner's attempt and reveals only a successfully concluded exercise", () => {
	const { id } = chatStore.createChat("Fixture", "practice");
	const problem = call("problem", { statement: "Résistance sous 3 V et 1 A ?", mode: "recall", modelSolution: "R = U / I = 3 Ω." });
	const reasoning = newThinkingMessage("problem", "Je multiplie.");
	const history = [problem, result("problem"), reasoning];
	const conclude = call("conclude", { outcome: "surrendered", verdict: "Tu as inversé la formule." });
	chatStore.saveMessages(id, [...history, conclude]);
	const attempt = { id: reasoning.id, role: "user", text: JSON.stringify({ question: "Résistance sous 3 V et 1 A ?", learnerAnswer: "Je multiplie." }) };
	assert.deepEqual(microMessages(id, 2), [attempt]);
	chatStore.saveMessages(id, [...history, conclude, result("conclude")]);
	assert.deepEqual(microMessages(id, 2), [attempt, { id: conclude.id, role: "assistant",
		text: "Résistance sous 3 V et 1 A ?\nsurrendered\nTu as inversé la formule.\nR = U / I = 3 Ω." }]);
});

test("private fields, hidden markers, oversized messages and imprecise provenance are excluded", () => {
	const { id } = chatStore.createChat("Fixture");
	const user = newUserMessage("Un exemple", [{ type: "image", data: "PRIVATE", mimeType: "image/png" }]);
	chatStore.saveMessages(id, [
		newUserMessage("api_key=SECRET_VALUE"), newUserMessage("x".repeat(103 * 1024)),
		call("read", { path: "PRIVATE" }), result("read"),
		{ id: "internal", role: "custom", customType: "compaction", display: false, details: {}, timestamp: 1, content: "PRIVATE" },
		{ ...fauxAssistantMessage("partial", { stopReason: "aborted" }), id: "partial" }, user,
	]);
	assert.deepEqual(microMessages(id), [{ id: user.id, role: "user", text: "Un exemple" }]);
	chatStore.saveMessages(id, [user, user]);
	assert.equal(microMessages(id), null);
	assert.equal(microMessages("../" + id), null);
});

test("the actual turn handler queues the saved input and feedback once without reprocessing older history", async () => {
	const { createFauxCore } = await import("@earendil-works/pi-ai");
	const { createPracticeAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const { runningTurn } = await import("../src/server/turn-runs.ts");
	const { microPreferences } = await import("../src/server/study/micro-preferences.ts");
	const { createMicroReviewStore } = await import("../src/store/micro-review.ts");
	const ledger = createMicroReviewStore(path.join(home, "data", "study"));
	process.env.OPENROUTER_API_KEY = "fixture-only";
	const enabled = microPreferences.update(microPreferences.read().revision, true);
	try {
		for (const kind of [undefined, "practice"] as const) {
			const { id } = chatStore.createChat("Fixture", kind);
			chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
			chatStore.saveMessages(id, [newUserMessage("Ancienne question"), { ...fauxAssistantMessage("Ancienne réponse."), id: "old" }]);
			const faux = createFauxCore({});
			faux.setResponses([() => fauxAssistantMessage("La loi d’Ohm relie U, R et I.")]);
			const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
			const response = await handleChatInput(id, { type: "text", text: "Et la loi d’Ohm ?" }, opts => kind === "practice"
				? createPracticeAgent({ chatId: id, chatStore }, { engine, messages: opts.messages })
				: createTeacherAgent(undefined, { engine, messages: opts.messages }));
			assert.equal(response.status, 200);
			const turn = runningTurn(id);
			if (turn) await new Response(turn.subscribe()).text();
			const jobs = ledger.read().jobs.filter(job => job.chatId === id);
			assert.equal(jobs.length, 1);
			assert.equal(jobs[0]!.fromIndex, 2);
			assert.equal(jobs[0]!.sources.length, 2);
			assert.equal(jobs[0]!.waiting, false);
		}
	} finally {
		microPreferences.update(enabled.revision, false);
	}
	assert.deepEqual(ledger.read().jobs, []);
});
