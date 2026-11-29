import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";

// Set the real composition root's paths before importing any store/runtime.
// This file runs in its own test process, like the other native integration tests.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-runtime-sources-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n", { mode: 0o600 });
after(() => fs.rmSync(directory, { recursive: true, force: true }));
const { createStudyRuntime } = await import("../src/server/study/runtime.ts");
const { createStudyHttpResponse } = await import("../src/server/study/http.ts");
const { chatStore } = await import("../src/store/chats.ts");

it("returns an empty source list for a real new lesson without a plan but refuses absent chats and captures", async () => {
	const originalFetch = globalThis.fetch;
	let networkCalls = 0;
	globalThis.fetch = (async () => { networkCalls++; throw new Error("The source-list integration test forbids network calls."); }) as typeof fetch;
	const runtime = createStudyRuntime();
	try {
		const chat = chatStore.createChat("Temporary new lesson without a plan");
		assert.equal(chatStore.getChat(chat.id)?.tree, undefined);
		const filename = path.join(process.env.LH_DATA_DIR!, "chats", `${chat.id}.json`);
		const before = fs.readFileSync(filename, "utf8");
		const respond = createStudyHttpResponse({ getRuntime: () => runtime });
		const response = await respond(new Request(`http://localhost/api/study/sources?chatId=${chat.id}`));
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { chatId: chat.id, title: chat.title, nodes: [] });
		assert.equal(fs.readFileSync(filename, "utf8"), before, "Listing an empty lesson must not rewrite the native chat.");
		assert.equal((await respond(new Request("http://localhost/api/study/sources?chatId=chat_absent"))).status, 404);
		assert.equal((await respond(new Request(`http://localhost/api/study/sources/${chat.id}/unavailable_node`))).status, 404);
		assert.equal((await respond(new Request("http://localhost/api/study/sources/chat_absent/unavailable_node"))).status, 404);
		assert.throws(() => runtime.captureSource(chat.id, "unavailable_node"), { code: "source_missing" });
		assert.equal(networkCalls, 0, "An empty source list cannot call an AI or Push service.");
	} finally { await runtime.dispose(); globalThis.fetch = originalFetch; }
});

it("joins every native node to real checkpoints and active/archived sheets beyond the store's 50-item pages", async () => {
	const originalFetch = globalThis.fetch;
	let networkCalls = 0;
	globalThis.fetch = (async () => { networkCalls++; throw new Error("The source-list integration test forbids network calls."); }) as typeof fetch;
	const runtime = createStudyRuntime();
	try {
		const chat = chatStore.createChat("Temporary pagination integration");
		const nodes = Array.from({ length: 123 }, (_value, index) => ({ id: `node_${String(index).padStart(3, "0")}`, title: `Learning step ${index}` }));
		chatStore.saveTree(chat.id, { version: 1, nodes, edges: [] });
		const messages: LhMessage[] = nodes.flatMap((node, index) => {
			const callId = `quiz_${index}`;
			return [
				{ ...fauxAssistantMessage([
					fauxToolCall("send_to_user", { message: `Explanation for ${node.id}.` }, { id: `output_${index}` }),
					fauxToolCall("quiz", { nodeId: node.id, type: "check", question: `Question for ${node.id}?`, options: [{ value: "a", label: "Answer" }, { value: "b", label: "Other answer" }], correctAnswer: "a", explanation: "Accepted explanation." }, { id: callId }),
				], { stopReason: "toolUse" }), id: `m_teacher_${index}` } as LhMessage,
				{ role: "toolResult", id: `m_answer_${index}`, toolCallId: callId, toolName: "quiz", isError: false, timestamp: 1,
					content: [{ type: "text", text: "Native accepted answer." }], details: { kind: "quiz", questionText: `Question for ${node.id}?`, answers: [{ index: 0, label: "Answer" }], dontKnow: false, correct: true, explanation: "Accepted explanation.", answeredAt: "2026-11-29T12:00:00.000Z" } } as unknown as LhMessage,
			];
		});
		chatStore.saveMessages(chat.id, messages);
		const links = new Map<string, { checkpointId: string; sheetId: string; archived: boolean }>();
		for (const [index, node] of nodes.entries()) {
			const source = runtime.captureSource(chat.id, node.id);
			const proposed = runtime.store.proposeCheckpoint(source);
			const checkpoint = runtime.store.confirmCheckpoint({ id: proposed.id, expectedRevision: proposed.revision });
			const { generation } = runtime.store.acceptGeneration({ checkpointId: checkpoint.id, sourceDigest: source.sourceDigest, sourceRevision: checkpoint.revision,
				expectedSheetRevision: null, attemptId: `fixture_${index}`, purpose: "manual" });
			const sheet = runtime.store.commitGeneratedSheet({ generationId: generation.id, currentSourceDigest: source.sourceDigest, result: {
				title: `Sheet for ${node.id}`, objective: "Fixture objective", essentialIdea: "Fixture idea", method: "Fixture method", workedExample: "Fixture example",
				pitfalls: [], recallQuestion: "Fixture recall?", transferExercise: "Fixture transfer", cards: [],
			} }).sheet!;
			const archived = index % 2 === 0;
			if (archived) runtime.store.archiveSheet({ id: sheet.id, expectedRevision: sheet.revision, archived: true });
			links.set(node.id, { checkpointId: checkpoint.id, sheetId: sheet.id, archived });
		}
		assert.equal(runtime.store.listCheckpoints({ chatId: chat.id, limit: 50 }).total, 123);
		assert.equal(runtime.store.listSheets({ chatId: chat.id, archived: false, limit: 50 }).total, 61);
		assert.equal(runtime.store.listSheets({ chatId: chat.id, archived: true, limit: 50 }).total, 62);
		const before = fs.readFileSync(path.join(process.env.LH_DATA_DIR!, "study", "state.json"), "utf8");
		const response = await createStudyHttpResponse({ getRuntime: () => runtime })(new Request(`http://localhost/api/study/sources?chatId=${chat.id}`));
		assert.equal(response.status, 200);
		const result = await response.json();
		assert.equal(result.chatId, chat.id); assert.equal(result.nodes.length, 123);
		for (const node of result.nodes) {
			const expected = links.get(node.nodeId)!;
			assert(expected, "The source must be one of the native plan nodes.");
			assert.equal(node.hasEvidence, true);
			assert.equal(node.checkpoint.id, expected.checkpointId, node.nodeId);
			assert.equal(node.sheet.id, expected.sheetId, node.nodeId);
			assert.equal(Boolean(node.sheet.archivedAt), expected.archived, node.nodeId);
		}
		assert.equal(fs.readFileSync(path.join(process.env.LH_DATA_DIR!, "study", "state.json"), "utf8"), before, "Listing sources must not rewrite the ledger.");
		assert.equal(networkCalls, 0, "Reading source links cannot call an AI or Push service.");
	} finally { await runtime.dispose(); globalThis.fetch = originalFetch; }
});
