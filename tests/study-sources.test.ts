import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ChatRecord } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginQuestionSnapshot } from "../src/core/plugin-questions.ts";
import { StudyDomainError } from "../src/core/study.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-sources-"));
process.env.LH_DATA_DIR = path.join(home, "data");
process.env.LH_AUTH_FILE = path.join(home, "auth.json");
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { buildStudySourceSnapshot, captureStudySource, inspectStudySource, listStudySourceNodes } = await import("../src/server/study/sources.ts");
const { studyCheckpointPlanFingerprint } = await import("../src/agent/tools/study-checkpoint.ts");
const timestamp = "2026-11-29T12:00:00.000Z";
const now = () => new Date(timestamp);
function teacher(id = "m_teacher", nodeId = "voltage", callId = "quiz_one", body = "Une tension compare deux potentiels."): LhMessage {
	return { ...fauxAssistantMessage([
		fauxToolCall("send_to_user", { message: body }, { id: `output_${id}` }),
		fauxToolCall("quiz", { nodeId, type: "check", question: "Que compare une tension ?", options: [{ value: "a", label: "Deux potentiels" }, { value: "b", label: "Deux courants" }],
			explanation: "HIDDEN-BEFORE-ANSWER", correctAnswer: "a" }, { id: callId }),
	], { stopReason: "toolUse" }), id } as LhMessage;
}
function answer(callId = "quiz_one", id = "m_answer", overrides: Record<string, unknown> = {}): LhMessage {
	return { role: "toolResult", id, toolCallId: callId, toolName: "quiz", isError: false, timestamp: 2, content: [{ type: "text", text: "native compact answer" }],
		details: { kind: "quiz", questionText: "Que compare une tension ?", answers: [{ index: 0, label: "Deux potentiels" }], dontKnow: false, correct: true,
			explanation: "La différence de potentiel.", answeredAt: timestamp, ...overrides } } as unknown as LhMessage;
}
function chat(messages: LhMessage[] = [teacher(), answer()]): ChatRecord {
	return { id: "chat_fixture", title: "Électricité", createdAt: timestamp, updatedAt: timestamp, messages,
		tree: { version: 1, nodes: [{ id: "voltage", title: "Tension", summary: "Différence de potentiel" }, { id: "current", title: "Courant" }, { id: "resistance", title: "Résistance" }],
			edges: [{ from: "voltage", to: "current" }, { from: "current", to: "resistance" }] } };
}
function pluginPose(): { pose: LhMessage; answer: LhMessage } {
	const snapshot: PluginQuestionSnapshot = { protocolVersion: 1, pluginId: "fixture", typeId: "example", label: "Question", variant: "teach", questionId: "question_plugin", contractVersion: 1,
		occurrence: { messageId: "m_plugin", contentIndex: 0, toolCallId: "plugin_call", toolName: "plugin_check" },
		input: { question: "Explique la tension.", type: "check", nodeId: "voltage", payload: { privateReference: "PRIVATE-QUESTION-PAYLOAD" } },
		questionSchema: { type: "object", properties: { privateReference: { type: "string" } }, required: ["privateReference"], additionalProperties: false },
		answerSchema: { type: "string" }, showThinking: true, requiresAnswerRefinement: false };
	const pose = { ...fauxAssistantMessage([fauxToolCall("plugin_check", { question: snapshot.input.question, payload: snapshot.input.payload, type: "check", nodeId: "current" }, { id: "plugin_call" })], { stopReason: "toolUse" }),
		id: "m_plugin", lhQuestions: { "0": snapshot } } as LhMessage;
	const answer = { role: "toolResult", id: "m_plugin_answer", toolCallId: "plugin_call", toolName: "plugin_check", isError: false, timestamp: 2,
		lhQuestionOccurrence: snapshot.occurrence, content: [{ type: "text", text: "answer" }],
		details: { kind: "plugin-question", pluginId: "fixture", typeId: "example", contractVersion: 1, questionId: "question_plugin", answer: "Deux points.",
			grading: { result: { correct: true } }, answeredAt: timestamp } } as unknown as LhMessage;
	return { pose, answer };
}
const missing = (error: unknown) => error instanceof StudyDomainError && error.code === "source_missing";

describe("native practical-sheet source snapshots", () => {
	it("links native messages and preserves literal teaching text without writes", () => {
		const record = chat(), before = JSON.stringify(record);
		const result = captureStudySource({ chatId: record.id, nodeId: "voltage" }, { getChat: () => record, now });
		assert.equal(result.evidence.length, 2); assert.equal(result.evidence[0]?.messageId, "m_teacher");
		assert.equal(result.evidence[1]?.answerMessageId, "m_answer"); assert.equal(result.evidence[1]?.observedResult, "correct");
		assert.equal(result.nodeTitle, "Tension"); assert.equal(result.evidence[0]?.text, "Une tension compare deux potentiels.");
		assert.equal(JSON.stringify(record), before); assert.equal(fs.existsSync(path.join(home, "data", "study")), false);
	});
	it("does not expose an unanswered question's committed answer or explanation", () => {
		const record = chat([teacher()]);
		const result = buildStudySourceSnapshot(record, "voltage", { now });
		assert.equal(result.evidence.length, 1); assert.equal(result.evidence[0]?.kind, "explanation");
		assert(!JSON.stringify(result).includes("HIDDEN-BEFORE-ANSWER")); assert(!JSON.stringify(result).includes("correctAnswer"));
		assert(!JSON.stringify(result).includes("Que compare une tension ?"));
	});
	it("does not treat transient acknowledgements, dismissed answers, or errors as evidence of an answer", () => {
		for (const result of [answer("quiz_one", "c_ack"), answer("quiz_one", "m_dismissed", { dismissed: true }), { ...answer(), isError: true } as LhMessage]) {
			const value = buildStudySourceSnapshot(chat([teacher(), result]), "voltage", { now });
			assert.equal(value.evidence.filter(item => item.kind === "native-question").length, 0);
		}
	});
	it("an error or aborted assistant does not become delivered teaching", () => {
		for (const stopReason of ["error", "aborted", "pending"] as const) assert.throws(() => buildStudySourceSnapshot(chat([{ ...teacher(), stopReason } as LhMessage]), "voltage"), missing);
	});
	it("a reused builtin call ID never binds a later answer to the old question occurrence", () => {
		const record = chat([teacher("m_old"), teacher("m_new"), answer()]);
		const questions = buildStudySourceSnapshot(record, "voltage", { now }).evidence.filter(item => item.kind === "native-question");
		assert.equal(questions.length, 1); assert.equal(questions[0]?.messageId, "m_new");
	});
	it("free recall remains ungraded even if a result contains a correctness-looking field", () => {
		const pose = { ...fauxAssistantMessage([fauxToolCall("explain", { nodeId: "voltage", type: "check", question: "Explique.", correctAnswer: "PRIVATE-COMMITMENT" }, { id: "recall_one" })], { stopReason: "toolUse" }), id: "m_recall" } as LhMessage;
		const result = { ...answer("recall_one"), toolName: "explain", details: { kind: "explain", questionText: "Explique.", text: "Je compare deux points.", correct: true, answeredAt: timestamp } } as unknown as LhMessage;
		const value = buildStudySourceSnapshot(chat([pose, result]), "voltage", { now });
		assert.equal(value.evidence[0]?.observedResult, "ungraded"); assert(!JSON.stringify(value).includes("PRIVATE-COMMITMENT"));
	});
	it("reads canonical plugin authority and keeps opaque grading ungraded", () => {
		const fixture = pluginPose(), value = buildStudySourceSnapshot(chat([fixture.pose, fixture.answer]), "voltage", { now });
		assert.equal(value.evidence.length, 1); assert.equal(value.evidence[0]?.kind, "plugin-question");
		assert.equal(value.evidence[0]?.observedResult, "ungraded"); assert(value.evidence[0]?.text.includes("Deux points."));
		assert(!JSON.stringify(value).includes("PRIVATE-QUESTION-PAYLOAD"));
		assert.throws(() => buildStudySourceSnapshot(chat([fixture.pose, { ...fixture.answer, lhQuestionOccurrence: { messageId: "other", contentIndex: 0, toolCallId: "plugin_call", toolName: "plugin_check" } } as LhMessage]), "voltage"), missing);
	});
	it("ignores timestamps and the unreliable native plan version when hashing sources", () => {
		const first = chat(), second = structuredClone(first); second.tree!.version = 900; second.updatedAt = "2026-12-01T12:00:00Z";
		const before = buildStudySourceSnapshot(first, "voltage", { now }), after = buildStudySourceSnapshot(second, "voltage", { now: () => new Date("2026-12-02T12:00:00Z") });
		assert.equal(before.sourceDigest, after.sourceDigest); assert.notEqual(before.capturedAt, after.capturedAt);
	});
	it("hashes relevant edge changes, not an unrelated edge or edge ordering", () => {
		const first = chat(), second = structuredClone(first); second.tree!.edges.reverse();
		assert.equal(buildStudySourceSnapshot(first, "voltage").sourceDigest, buildStudySourceSnapshot(second, "voltage").sourceDigest);
		second.tree!.edges = [{ from: "resistance", to: "current" }, { from: "voltage", to: "current" }];
		assert.equal(buildStudySourceSnapshot(first, "voltage").sourceDigest, buildStudySourceSnapshot(second, "voltage").sourceDigest);
		second.tree!.edges.push({ from: "voltage", to: "resistance" });
		assert.notEqual(buildStudySourceSnapshot(first, "voltage").sourceDigest, buildStudySourceSnapshot(second, "voltage").sourceDigest);
	});
	it("selected frozen evidence stays current after later turns, but changes when its own native content changes", () => {
		const record = chat(), accepted = buildStudySourceSnapshot(record, "voltage", { now });
		record.messages.push(teacher("m_later", "voltage", "later_call", "A later independent explanation."), answer("later_call", "m_later_answer"));
		assert.equal(inspectStudySource(accepted, { getChat: () => record }).status, "current");
		const modified = structuredClone(record); (modified.messages[0] as LhMessage & { role: "assistant" }).content[0] = fauxToolCall("send_to_user", { message: "The original explanation changed." }, { id: "output_m_teacher" });
		assert.equal(inspectStudySource(accepted, { getChat: () => modified }).status, "stale");
		assert.equal(inspectStudySource(accepted, { getChat: () => null }).status, "missing");
	});
	it("lists only native nodes and never invents a chapter or a practical mastery score", () => {
		const record = chat(), result = listStudySourceNodes(record.id, { getChat: () => record });
		assert.deepEqual(result.nodes, [{ nodeId: "voltage", title: "Tension", hasEvidence: true }, { nodeId: "current", title: "Courant", hasEvidence: false }, { nodeId: "resistance", title: "Résistance", hasEvidence: false }]);
		assert.throws(() => captureStudySource({ chatId: record.id, nodeId: "invented" }, { getChat: () => record }), missing);
		assert.throws(() => captureStudySource({ chatId: "../owner", nodeId: "voltage" }, { getChat: () => { throw Error("must not read"); } }), error => error instanceof StudyDomainError && error.code === "invalid_input");
		const practice = { ...record, kind: "practice" as const, tree: undefined };
		assert.deepEqual(listStudySourceNodes(practice.id, { getChat: () => practice }), { chatId: practice.id, title: practice.title, nodes: [] });
		assert.throws(() => captureStudySource({ chatId: practice.id, nodeId: "voltage" }, { getChat: () => practice }), missing);
	});
	it("lists an existing lesson without a plan as empty while keeping captured and absent sources unavailable", () => {
		const record = chat(), snapshot = buildStudySourceSnapshot(record, "voltage");
		record.tree = undefined;
		const before = JSON.stringify(record);
		assert.deepEqual(listStudySourceNodes(record.id, { getChat: () => record }), { chatId: record.id, title: record.title, nodes: [] });
		assert.throws(() => captureStudySource({ chatId: record.id, nodeId: "voltage" }, { getChat: () => record }), missing);
		assert.deepEqual(inspectStudySource(snapshot, { getChat: () => record }), { status: "missing" });
		assert.equal(JSON.stringify(record), before);
		assert.throws(() => listStudySourceNodes("chat_absent", { getChat: () => null }), missing);
		assert.throws(() => captureStudySource({ chatId: "chat_absent", nodeId: "voltage" }, { getChat: () => null }), missing);
	});
	it("does not assign an untagged teaching batch to the preceding question's node", () => {
		const unrelated = { ...fauxAssistantMessage([fauxToolCall("send_to_user", { message: "This may concern a different chapter." }, { id: "output_unbound" })], { stopReason: "toolUse" }), id: "m_unbound" } as LhMessage;
		const value = buildStudySourceSnapshot(chat([teacher(), answer(), unrelated]), "voltage");
		assert(!JSON.stringify(value).includes("This may concern a different chapter."));
	});
	it("binds checkpoint-summary prose only to its acknowledged native node", () => {
		const summary = { ...fauxAssistantMessage([fauxToolCall("send_to_user", { message: "Un résumé du courant." }, { id: "output_summary" }), fauxToolCall("study_checkpoint", { nodeId: "current" }, { id: "checkpoint_call" })], { stopReason: "toolUse" }), id: "m_summary" } as LhMessage;
		const record = chat([teacher(), answer(), summary]);
		const ack = { role: "toolResult", id: "m_checkpoint_ack", toolName: "study_checkpoint", toolCallId: "checkpoint_call", isError: false, timestamp: 2, content: [{ type: "text", text: "pending" }],
			details: { schemaVersion: 1, tool: "study_checkpoint", status: "pending", nodeId: "current", planFingerprint: studyCheckpointPlanFingerprint(record.tree, "current") } } as unknown as LhMessage;
		record.messages.push(ack);
		assert.equal(buildStudySourceSnapshot(record, "current").evidence[0]?.text, "Un résumé du courant.");
		assert(!JSON.stringify(buildStudySourceSnapshot(record, "voltage")).includes("Un résumé du courant."));
		const failed = structuredClone(record); (failed.messages.at(-1) as LhMessage & { role: "toolResult" }).isError = true;
		assert.throws(() => buildStudySourceSnapshot(failed, "current"), missing);
	});
	it("rejects missing selections and oversized sources instead of silently truncating them", () => {
		assert.throws(() => buildStudySourceSnapshot(chat(), "voltage", { evidenceIds: ["missing"] }), missing);
		assert.throws(() => buildStudySourceSnapshot(chat([teacher("m_big", "voltage", "quiz_big", "x".repeat(70_000))]), "voltage"), error => error instanceof StudyDomainError && error.code === "invalid_input");
	});
});
