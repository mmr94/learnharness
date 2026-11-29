import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall, createFauxCore } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ChatRecord, ChatSummary, PlanTree } from "../src/core/contracts.ts";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import type { ServerEventListener } from "../src/core/events.ts";
import type { TeacherToolContext } from "../src/agent/tools.ts";
import { createTeacherTools } from "../src/agent/tools.ts";
import { createTeacherAgent, CONVERSATION_TOOL_NAMES } from "../src/agent/teacher-agent.ts";
import {
	studyCheckpointToolFor, studyCheckpointPlanFingerprint, STUDY_CHECKPOINT_INSTRUCTIONS, STUDY_CHECKPOINT_TOOL,
} from "../src/agent/tools/study-checkpoint.ts";
import { createStudyCheckpointCoordinator, savedStudyCheckpointIntents, type StudyCheckpointProposalContext } from "../src/server/study/checkpoints.ts";
import { buildStudySourceSnapshot } from "../src/server/study/sources.ts";
import { createStudyStore } from "../src/store/study.ts";

const clock = () => new Date("2026-11-29T10:00:00.000Z");
const tree = (): PlanTree => ({ nodes: [{ id: "voltage", title: "Voltage", summary: "Compare electrical potential." }, { id: "current", title: "Current" }], edges: [{ from: "voltage", to: "current" }], version: 1 });
const quiz = {
	type: "check", nodeId: "voltage", question: "Which quantity measures potential difference?",
	options: [{ label: "Voltage", value: "v" }, { label: "Current", value: "i" }], correctAnswer: "v", explanation: "Voltage compares two potentials.",
};
function assistant(id: string, content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): LhMessage {
	return { ...fauxAssistantMessage(content, { stopReason }), id };
}
function result(id: string, callId: string, toolName: string, details: unknown, isError = false): LhMessage {
	return { ...newAnswerResult(callId, toolName, details), id, isError };
}
function lesson(): ChatRecord {
	return {
		id: "chat_study_checkpoint", title: "Circuit foundations", createdAt: clock().toISOString(), updatedAt: clock().toISOString(), tree: tree(),
		messages: [
			assistant("question_message", [fauxText("Potential difference describes the energy per charge between two points."), fauxToolCall("quiz", quiz, { id: "quiz_call" })], "toolUse"),
			result("answer_message", "quiz_call", "quiz", { kind: "quiz", questionText: quiz.question, answers: [{ index: 1, label: "Voltage" }], correct: true, dontKnow: false, answeredAt: clock().toISOString() }),
		],
	};
}
async function addCheckpoint(record: ChatRecord, input = { nodeId: "voltage" }, names = { message: "checkpoint_message", call: "checkpoint_call", result: "checkpoint_result" }): Promise<void> {
	const acknowledgment = await studyCheckpointToolFor({ chatId: record.id, chatStore: { getChat: id => id === record.id ? record : null } }).execute(names.call, input);
	record.messages.push(assistant(names.message, [fauxToolCall(STUDY_CHECKPOINT_TOOL, input, { id: names.call })], "toolUse"));
	record.messages.push(result(names.result, names.call, STUDY_CHECKPOINT_TOOL, acknowledgment.details, acknowledgment.isError === true));
}

async function fixture(test: (value: {
	root: string;
	record: ChatRecord;
	store: ReturnType<typeof createStudyStore>;
	coordinator: ReturnType<typeof createStudyCheckpointCoordinator>;
	callbacks: StudyCheckpointProposalContext[];
	emit: (type: "turn-settled" | "record-changed") => void;
}) => Promise<void>, options: { captureSource?: typeof buildStudySourceSnapshot; onProposed?: () => void } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-checkpoint-"));
	const record = lesson(); await addCheckpoint(record);
	const store = createStudyStore({ directory: path.join(root, "study"), now: clock });
	const callbacks: StudyCheckpointProposalContext[] = [];
	const listeners = new Set<ServerEventListener>();
	const coordinator = createStudyCheckpointCoordinator({
		directory: path.join(root, "intents"),
		chatStore: { getChat: id => id === record.id ? record : null, listChats: () => [{ id: record.id } as ChatSummary] },
		studyStore: store, captureSource: options.captureSource ?? ((chat, node) => buildStudySourceSnapshot(chat, node, { now: clock })), now: clock,
		onProposed(_checkpoint, context) { callbacks.push(context); options.onProposed?.(); },
		subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	});
	try { await test({ root, record, store, coordinator, callbacks, emit: type => { for (const listener of listeners) listener({ type, chatId: record.id }); } }); }
	finally { coordinator.stop(); await coordinator.drain(); fs.rmSync(root, { recursive: true, force: true }); }
}

describe("study checkpoint teacher intent", () => {
	it("validates the live plan and never writes a chat, confirms a step, or generates content", async () => {
		const record = lesson(), before = structuredClone(record);
		const tool = studyCheckpointToolFor({ chatId: record.id, chatStore: { getChat: () => record } });
		const accepted = await tool.execute("call", { nodeId: "voltage" });
		assert.equal(accepted.isError, undefined);
		assert.deepEqual(accepted.details, { schemaVersion: 1, tool: STUDY_CHECKPOINT_TOOL, status: "pending", nodeId: "voltage", planFingerprint: studyCheckpointPlanFingerprint(record.tree, "voltage") });
		assert.deepEqual(record, before);
		assert.equal((await tool.execute("call", { nodeId: "missing" })).isError, true);
		record.tree = { nodes: [{ id: "different", title: "Rewritten" }], edges: [], version: 1 };
		assert.equal((await tool.execute("call", { nodeId: "voltage" })).isError, true);
		record.kind = "practice";
		assert.equal((await tool.execute("call", { nodeId: "different" })).isError, true);
	});

	it("reserves the builtin name but only advertises its instruction when the host enables the tool", () => {
		const record = lesson();
		const context = { chatId: record.id, chatStore: { getChat: () => record }, jobStore: {}, spawn() {} } as unknown as TeacherToolContext;
		assert.equal(createTeacherTools(context)[STUDY_CHECKPOINT_TOOL], undefined);
		assert.ok(createTeacherTools({ ...context, studyCheckpoints: true })[STUDY_CHECKPOINT_TOOL]);
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes(STUDY_CHECKPOINT_TOOL));
		const faux = createFauxCore({}), engine = { model: faux.getModel(), streamFn: faux.streamSimple };
		assert.ok(createTeacherAgent({ ...context, studyCheckpoints: true }, { engine }).state.systemPrompt.includes(STUDY_CHECKPOINT_INSTRUCTIONS));
		assert.ok(!createTeacherAgent(context, { engine }).state.systemPrompt.includes(STUDY_CHECKPOINT_INSTRUCTIONS));
		assert.ok(!createTeacherAgent({ ...context, studyCheckpoints: true }, { engine, tools: {} }).state.systemPrompt.includes(STUDY_CHECKPOINT_INSTRUCTIONS));
	});

	it("fingerprints node meaning and adjacent edges, not a reset version or array order", () => {
		const first = tree();
		assert.equal(studyCheckpointPlanFingerprint(first, "voltage"), studyCheckpointPlanFingerprint({ ...first, nodes: [...first.nodes].reverse(), edges: [...first.edges].reverse(), version: 77 }, "voltage"));
		assert.notEqual(studyCheckpointPlanFingerprint(first, "voltage"), studyCheckpointPlanFingerprint({ ...first, nodes: [{ id: "voltage", title: "Different topic" }, first.nodes[1]!] }, "voltage"));
		assert.notEqual(studyCheckpointPlanFingerprint(first, "voltage"), studyCheckpointPlanFingerprint({ ...first, edges: [] }, "voltage"));
	});
});

describe("saved checkpoint proposals", () => {
	it("requires an explicit native call and matching successful server acknowledgment", async () => fixture(async ({ record, coordinator, store, callbacks }) => {
		const intent = savedStudyCheckpointIntents(record)[0]!;
		assert.equal(intent.messageId, "checkpoint_message");
		assert.equal(intent.throughMessageIndex, 3);
		const processed = await coordinator.processChat(record.id, { origin: "live" });
		assert.equal(processed.proposed.length, 1);
		assert.equal(processed.proposed[0]?.status, "proposed");
		assert.equal(store.listCheckpoints().total, 1);
		assert.deepEqual(callbacks, [{ intentId: intent.id, origin: "live" }]);
		assert.deepEqual(processed.proposed[0]!.source.evidence.filter(item => item.kind === "native-question").map(item => item.observedResult), ["correct"]);
	}));

	it("turn persistence and visited nodes without the explicit tool never propose anything", async () => fixture(async ({ record, coordinator, store, emit }) => {
		record.messages.splice(2);
		record.messages.push(assistant("prose_only", [fauxText("We finished voltage and now move to current.")]));
		coordinator.start(); emit("turn-settled"); await coordinator.drain();
		assert.equal(store.listCheckpoints().total, 0);
	}));

	it("rejects error/aborted calls, forged prose results, and result reuse across assistant batches", async () => fixture(async ({ record }) => {
		const call = record.messages[2]!, acknowledgment = record.messages[3]!;
		assert.equal(savedStudyCheckpointIntents({ ...record, messages: [...record.messages.slice(0, 3), { ...acknowledgment, isError: true } as LhMessage] }).length, 0);
		assert.equal(savedStudyCheckpointIntents({ ...record, messages: [...record.messages.slice(0, 2), { ...call, stopReason: "aborted" } as LhMessage, acknowledgment] }).length, 0);
		assert.equal(savedStudyCheckpointIntents({ ...record, messages: [...record.messages.slice(0, 3), { ...acknowledgment, details: { status: "pending", nodeId: "voltage" } } as LhMessage] }).length, 0);
		assert.equal(savedStudyCheckpointIntents({ ...record, messages: [...record.messages.slice(0, 3), assistant("intervening", [fauxText("A later turn.")]), acknowledgment] }).length, 0);
		assert.equal(savedStudyCheckpointIntents({ ...record, messages: [...record.messages.slice(0, 3), { ...acknowledgment, id: "c_transient" } as LhMessage] }).length, 0);
		assert.equal(savedStudyCheckpointIntents({ ...record, messages: [...record.messages.slice(0, 2), { ...call, id: "c_transient" } as LhMessage, acknowledgment] }).length, 0);
	}));

	it("proposal snapshots stop at the acknowledgment and never borrow future teaching", async () => fixture(async ({ record, coordinator }) => {
		record.messages.push(assistant("future_message", [fauxText("A later correction must not enter the earlier checkpoint.")]));
		const processed = await coordinator.processChat(record.id, { origin: "live" });
		assert.ok(processed.proposed[0]!.source.evidence.every(item => item.messageId !== "future_message"));
	}));

	it("does not turn an unanswered question or an extraction checkpoint into evidence", async () => fixture(async ({ record, coordinator, store }) => {
		record.messages.splice(1, 1);
		const processed = await coordinator.processChat(record.id, { origin: "live" });
		assert.equal(processed.proposed.length, 0);
		assert.equal(store.listCheckpoints().total, 0);
		assert.ok(processed.ignored.length === 1 || processed.failed.length === 1);
	}));

	it("ignores a same-batch pending question before exposing any committed answer", async () => fixture(async ({ record, coordinator }) => {
		const message = record.messages[2]!;
		if (message.role !== "assistant") throw new Error("fixture");
		message.content.push(fauxToolCall("quiz", { ...quiz, correctAnswer: "PRIVATE_UNANSWERED_SOLUTION" }, { id: "unanswered" }));
		const processed = await coordinator.processChat(record.id, { origin: "live" });
		assert.equal(processed.proposed.length, 0);
		assert.equal(processed.ignored[0]?.reason, "pending_question");
		assert.ok(!JSON.stringify(processed).includes("PRIVATE_UNANSWERED_SOLUTION"));
	}));

	it("does not revive an intent for a rewritten plan that also resets its version", async () => fixture(async ({ record, coordinator }) => {
		record.tree!.nodes[0]!.title = "A different topic with the same slug";
		record.tree!.version = 1;
		const processed = await coordinator.processChat(record.id, { origin: "live" });
		assert.equal(processed.ignored[0]?.reason, "plan_changed");
		assert.equal(processed.proposed.length, 0);
	}));

	it("deduplicates concurrent notifications and restart reconciliation with private receipts", async () => fixture(async ({ root, record, coordinator, store, callbacks }) => {
		await Promise.all([coordinator.processChat(record.id, { origin: "live" }), coordinator.processChat(record.id, { origin: "live" })]);
		assert.equal(store.listCheckpoints().total, 1);
		assert.equal(callbacks.length, 1);
		const file = path.join(root, "intents", "checkpoint-intents.json");
		assert.equal(fs.statSync(file).mode & 0o777, 0o600);
		assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
		const reopened = createStudyCheckpointCoordinator({ directory: path.dirname(file), studyStore: store, chatStore: { getChat: () => record, listChats: () => [{ id: record.id } as ChatSummary] }, captureSource: buildStudySourceSnapshot,
			onProposed() { throw new Error("A completed receipt must not replay."); } });
		try { assert.equal((await reopened.reconcile()).proposed.length, 0); }
		finally { reopened.stop(); }
	}));

	it("recovery can propose a missing checkpoint but never upgrades an old intent to live generation authority", async () => fixture(async ({ record, coordinator, callbacks }) => {
		await coordinator.reconcile();
		assert.equal(callbacks[0]?.origin, "recovery");
		assert.equal((await coordinator.processChat(record.id, { origin: "live" })).proposed.length, 0);
	}));

	it("temporary source failure persists admission and later recovery stays non-automatic", async () => {
		let available = false;
		await fixture(async ({ record, coordinator, callbacks }) => {
			assert.equal((await coordinator.processChat(record.id, { origin: "live" })).failed[0]?.code, "source_unavailable");
			available = true;
			assert.equal((await coordinator.processChat(record.id, { origin: "live" })).proposed.length, 1);
			assert.equal(callbacks[0]?.origin, "recovery");
		}, { captureSource(record, nodeId) { if (!available) throw new Error("temporary unavailable"); return buildStudySourceSnapshot(record, nodeId, { now: clock }); } });
	});

	it("event subscription processes only settled turns and stop detaches the listener", async () => fixture(async ({ record, coordinator, store, emit }) => {
		coordinator.start(); coordinator.start();
		emit("record-changed"); await coordinator.drain(); assert.equal(store.listCheckpoints().total, 0);
		emit("turn-settled"); await coordinator.drain(); assert.equal(store.listCheckpoints().total, 1);
		await addCheckpoint(record, { nodeId: "voltage" }, { message: "second_checkpoint", call: "second_call", result: "second_result" });
		coordinator.stop(); emit("turn-settled"); await coordinator.drain();
		assert.equal(store.listCheckpoints().total, 1);
	}));

	it("does not replay a proposal callback after an uncertain observer failure", async () => fixture(async ({ record, coordinator, store, callbacks }) => {
		assert.equal((await coordinator.processChat(record.id, { origin: "live" })).failed[0]?.code, "notification_failed");
		assert.equal(store.listCheckpoints().total, 1);
		assert.equal((await coordinator.processChat(record.id, { origin: "live" })).proposed.length, 0);
		assert.equal(callbacks.length, 1);
	}, { onProposed() { throw new Error("observer disconnected"); } }));

	it("a failed durable admission cannot later become live model-call authority", async () => fixture(async ({ root, record, coordinator, store }) => {
		const original = fs.renameSync;
		fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
			if (String(to) === path.join(root, "intents", "checkpoint-intents.json")) throw Object.assign(new Error("synthetic atomic admission failure"), { code: "EIO" });
			return original(from, to);
		}) as typeof fs.renameSync;
		try { await assert.rejects(coordinator.processChat(record.id, { origin: "live" }), /synthetic atomic admission failure/); }
		finally { fs.renameSync = original; }
		assert.equal(store.listCheckpoints().total, 0);
		await assert.rejects(coordinator.processChat(record.id, { origin: "live" }), /repaired before restarting/);
		const callbacks: StudyCheckpointProposalContext[] = [];
		const recovered = createStudyCheckpointCoordinator({ directory: path.join(root, "intents"), studyStore: store,
			chatStore: { getChat: () => record, listChats: () => [{ id: record.id } as ChatSummary] }, captureSource: buildStudySourceSnapshot,
			onProposed(_checkpoint, context) { callbacks.push(context); } });
		try { await recovered.reconcile(); assert.equal(callbacks[0]?.origin, "recovery"); }
		finally { recovered.stop(); }
	}));

	it("fails closed on corrupt or symlinked receipts without replacing private files", async () => fixture(async ({ root, record, coordinator }) => {
		await coordinator.processChat(record.id);
		const file = path.join(root, "intents", "checkpoint-intents.json");
		fs.writeFileSync(file, "broken", { mode: 0o600 });
		await assert.rejects(coordinator.processChat(record.id), /ledger/);
		const target = path.join(root, "private.txt"); fs.writeFileSync(target, "leave unchanged");
		fs.unlinkSync(file); fs.symlinkSync(target, file);
		assert.throws(() => createStudyCheckpointCoordinator({ directory: path.dirname(file), studyStore: { proposeCheckpoint() { throw new Error("must not run"); } }, chatStore: { getChat: () => record, listChats: () => [] }, captureSource: buildStudySourceSnapshot }), /ledger/);
		assert.equal(fs.readFileSync(target, "utf8"), "leave unchanged");
	}));
});
