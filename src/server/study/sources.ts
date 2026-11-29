/** Read native evidence without mutating a lesson, guessing mastery, or
 * disclosing the committed answer of a question the learner has not answered. */
import { createHash } from "node:crypto";
import type { ChatRecord } from "../../core/contracts.ts";
import type { PlanNode, PlanTree } from "../../core/contracts/plan.ts";
import {
	failedOutputCallIds, pluginQuestionCallsOf, pluginQuestionResultMatches, questionCallsOf, userFacingTextOf,
	type LhMessage,
} from "../../core/native-messages.ts";
import { readPluginQuestionAnswer } from "../../core/plugin-questions.ts";
import { parseQuestionInput } from "../../core/tool-parts.ts";
import { StudyDomainError, type StudyEvidence, type StudySourceSnapshot } from "../../core/study.ts";
import { validateStudySource } from "../../store/study.ts";
import { stores } from "../stores.ts";
import { STUDY_CHECKPOINT_TOOL, readStudyCheckpointAcknowledgment, studyCheckpointNodeId, studyCheckpointPlanFingerprint } from "../../agent/tools/study-checkpoint.ts";

export interface StudySourceOptions {
	getChat?: (id: string) => ChatRecord | null;
	now?: () => Date;
}
export interface StudySourceRequest { chatId: string; nodeId: string; evidenceIds?: string[] }
export interface StudySourceNodeList { chatId: string; title: string; nodes: Array<{ nodeId: string; title: string; hasEvidence: boolean }> }
export interface StudySourceInspection { status: "current" | "missing" | "stale"; currentDigest?: string }
interface SourceIndex { tree: PlanTree; evidence: Map<string, StudyEvidence[]> }

function invalid(message: string): never { throw new StudyDomainError("invalid_input", message); }
function missing(): never { throw new StudyDomainError("source_missing", "The selected native lesson or its evidence is unavailable."); }
function assertChatId(id: unknown): asserts id is string { if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,180}$/.test(id)) invalid("Invalid native session identity."); }
function assertNodeId(id: unknown): asserts id is string { if (typeof id !== "string" || id.length < 1 || id.length > 240 || /[\x00-\x1f\x7f]/.test(id)) invalid("Invalid native plan identity."); }
function validMessageId(id: unknown): id is string { return typeof id === "string" && id.length > 0 && id.length <= 240 && !/[\x00-\x1f\x7f]/.test(id) && !id.startsWith("c_"); }
function recordObject(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function stable(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stable);
	if (recordObject(value)) return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, stable(value[key])]));
	return value;
}
function digest(value: unknown): string { return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex"); }
function evidenceId(chatId: string, nodeId: string, kind: StudyEvidence["kind"], messageId: string, contentIndex: number, callId?: string, answerId?: string) {
	return `evidence_${digest([chatId, nodeId, kind, messageId, contentIndex, callId ?? null, answerId ?? null]).slice(0, 40)}`;
}

function loadChat(chatId: string, options: StudySourceOptions): ChatRecord {
	assertChatId(chatId);
	const record = (options.getChat ?? stores.chatStore.getChat)(chatId);
	if (!record || record.id !== chatId || !Array.isArray(record.messages)) missing();
	return record;
}
function readTree(record: ChatRecord): PlanTree {
	const tree = record.tree;
	if (!tree || !Array.isArray(tree.nodes) || !Array.isArray(tree.edges) || tree.nodes.length > 1_000 || tree.edges.length > 5_000) missing();
	const ids = new Set<string>();
	for (const node of tree.nodes) {
		if (!node || typeof node.id !== "string" || typeof node.title !== "string" || !node.title.trim() || ids.has(node.id)) missing();
		assertNodeId(node.id); ids.add(node.id);
	}
	for (const edge of tree.edges) if (!edge || !ids.has(edge.from) || !ids.has(edge.to)) missing();
	return tree;
}
function rawNode(input: unknown, nodeIds: ReadonlySet<string>): string | null {
	const id = recordObject(input) ? input.nodeId : undefined;
	return typeof id === "string" && nodeIds.has(id) ? id : null;
}

/** Builtin answer results predate occurrence metadata. Do not cross a reuse
 * of the same native call ID, accept a transient ack, or revive an error. */
function nativeResult(messages: readonly LhMessage[], start: number, toolCallId: string, toolName: string): LhMessage | undefined {
	for (let index = start + 1; index < messages.length; index++) {
		const message = messages[index]!;
		if (message.role === "assistant" && Array.isArray(message.content) && message.content.some(block => block.type === "toolCall" && block.id === toolCallId)) return;
		if (message.role !== "toolResult" || message.toolCallId !== toolCallId || message.toolName !== toolName) continue;
		if (!validMessageId(message.id)) continue;
		return message.isError ? undefined : message;
	}
}
function nativeAnswerText(result: LhMessage, question: ReturnType<typeof parseQuestionInput>): { text: string; observedResult: StudyEvidence["observedResult"] } | undefined {
	if (result.role !== "toolResult" || !recordObject(result.details) || !question) return;
	const data = result.details;
	if (!["quiz", "explain", "ask"].includes(String(data.kind)) || typeof data.questionText !== "string" || data.questionText !== question.question || data.dismissed === true || typeof data.answeredAt !== "string" || !Number.isFinite(Date.parse(data.answeredAt))) return;
	if (result.toolName === "quiz" && data.kind !== "quiz" || result.toolName === "explain" && data.kind !== "explain") return;
	const observedResult = data.kind === "quiz" && data.dontKnow === true ? "incorrect" : data.kind === "quiz" && typeof data.correct === "boolean" ? data.correct ? "correct" : "incorrect" : "ungraded";
	// Whitelist displayed native fields. Never copy correctAnswer from the
	// authored tool input, hidden schemas, images, or arbitrary result details.
	const answer = {
		question: question.question, ...("details" in question && typeof question.details === "string" ? { context: question.details } : {}),
		...(Array.isArray(data.options) ? { options: data.options } : {}),
		...(Array.isArray(data.answers) ? { answers: data.answers } : {}),
		...(typeof data.text === "string" ? { answer: data.text } : {}),
		...(typeof data.thinking === "string" ? { thinking: data.thinking } : {}),
		...(typeof data.readingThinking === "string" ? { readingThinking: data.readingThinking } : {}),
		...(data.dontKnow === true ? { dontKnow: true } : {}), observedResult,
		...(typeof data.explanation === "string" ? { explanation: data.explanation } : {}),
		...(typeof data.committed === "string" ? { committedAnswer: data.committed } : {}),
	};
	return { text: JSON.stringify(answer), observedResult };
}

function buildIndex(record: ChatRecord): SourceIndex {
	if (record.messages.length > 50_000) throw new StudyDomainError("limit_reached", "This session is too large for one practical-sheet checkpoint.");
	const tree = readTree(record), nodeIds = new Set(tree.nodes.map(node => node.id));
	const evidence = new Map<string, StudyEvidence[]>(), failedOutput = failedOutputCallIds(record.messages);
	const positions = new Map<string, number>();
	for (const [index, message] of record.messages.entries()) if (validMessageId(message.id)) {
		if (positions.has(message.id)) missing();
		positions.set(message.id, index);
	}
	const add = (nodeId: string, item: StudyEvidence) => {
		const items = evidence.get(nodeId) ?? []; items.push(item); evidence.set(nodeId, items);
	};
	for (const [messageIndex, message] of record.messages.entries()) {
		if (message.role !== "assistant" || !validMessageId(message.id) || !Array.isArray(message.content) || message.stopReason === "error" || message.stopReason === "aborted" || message.stopReason === "pending") continue;
		// The canonical scans validate saved native inputs/annotations. Pass the
		// one assistant so answered historical calls can be read as occurrences.
		const nativeCalls = questionCallsOf([message]).filter(call => call.status === "answerable" && (call.tool === "quiz" || call.tool === "explain"));
		const pluginCalls = pluginQuestionCallsOf([message]).filter(call => call.annotation.status === "posed" && call.annotation.snapshot.variant === "teach");
		const nodes = new Set<string>();
		for (const call of nativeCalls) { const node = rawNode(call.input, nodeIds); if (node) nodes.add(node); }
		for (const call of pluginCalls) { const node = call.annotation.status === "posed" ? rawNode(call.annotation.snapshot.input, nodeIds) : null; if (node) nodes.add(node); }
		for (const block of message.content) {
			if (block.type !== "toolCall" || block.name !== STUDY_CHECKPOINT_TOOL || block.argumentsError) continue;
			const node = studyCheckpointNodeId(block.arguments);
			if (!node || !nodeIds.has(node)) continue;
			for (let resultIndex = messageIndex + 1; resultIndex < record.messages.length; resultIndex++) {
				const result = record.messages[resultIndex]!;
				if (result.role === "assistant") break;
				if (result.role !== "toolResult" || result.toolName !== STUDY_CHECKPOINT_TOOL || result.toolCallId !== block.id) continue;
				const acknowledgment = !result.isError && validMessageId(result.id) ? readStudyCheckpointAcknowledgment(result.details, node) : null;
				if (acknowledgment?.planFingerprint === studyCheckpointPlanFingerprint(tree, node)) nodes.add(node);
				break;
			}
		}
		// A message addressing multiple nodes has no unambiguous ownership for
		// its general prose; retain its individually bound questions only. An
		// untagged batch is not assigned to whichever node happened to precede it.
		const proseNode = nodes.size === 1 ? [...nodes][0]! : null;
		if (proseNode) for (const [contentIndex, block] of message.content.entries()) {
			const texts = userFacingTextOf([block], failedOutput);
			for (const text of texts) add(proseNode, { id: evidenceId(record.id, proseNode, "explanation", message.id, contentIndex), kind: "explanation", messageId: message.id, contentIndex,
				...(block.type === "toolCall" ? { toolCallId: block.id, toolName: block.name } : {}), text });
		}
		for (const call of nativeCalls) {
			const node = rawNode(call.input, nodeIds); if (!node) continue;
			const result = nativeResult(record.messages, messageIndex, call.toolCallId, call.tool);
			const answer = result ? nativeAnswerText(result, parseQuestionInput(call.tool, call.input)) : undefined;
			if (!result || !answer) continue;
			add(node, { id: evidenceId(record.id, node, "native-question", message.id, call.contentIndex, call.toolCallId, result.id), kind: "native-question", messageId: message.id,
				contentIndex: call.contentIndex, toolCallId: call.toolCallId, toolName: call.tool, answerMessageId: result.id, ...answer });
		}
		for (const call of pluginCalls) {
			if (call.annotation.status !== "posed") continue;
			const snapshot = call.annotation.snapshot, node = rawNode(snapshot.input, nodeIds); if (!node) continue;
			const result = record.messages.slice(messageIndex + 1).find(item => validMessageId(item.id) && pluginQuestionResultMatches(item, call.occurrence, call.annotation));
			const answer = result?.role === "toolResult" ? readPluginQuestionAnswer(result.details, snapshot) : null;
			if (!result || !answer) continue;
			const text = JSON.stringify({ question: snapshot.input.question, answer: answer.answer, ...(answer.thinking ? { thinking: answer.thinking } : {}),
				...(answer.readingThinking ? { readingThinking: answer.readingThinking } : {}), ...(answer.grading ? { pluginFeedback: answer.grading } : {}) });
			// Plugin grading is plugin-specific JSON, not a universal correctness
			// contract. Preserve the feedback without promoting it to mastery.
			add(node, { id: evidenceId(record.id, node, "plugin-question", message.id, call.occurrence.contentIndex, call.occurrence.toolCallId, result.id), kind: "plugin-question",
				messageId: message.id, contentIndex: call.occurrence.contentIndex, toolCallId: call.occurrence.toolCallId, toolName: call.occurrence.toolName,
				answerMessageId: result.id, text, observedResult: "ungraded" });
		}
	}
	for (const items of evidence.values()) items.sort((a, b) => (positions.get(a.messageId)! - positions.get(b.messageId)!) || (a.contentIndex ?? 0) - (b.contentIndex ?? 0));
	return { tree, evidence };
}

function snapshotFromIndex(record: ChatRecord, nodeId: string, index: SourceIndex, options: { evidenceIds?: string[]; now?: () => Date }): StudySourceSnapshot {
	assertNodeId(nodeId);
	const node = index.tree.nodes.find(item => item.id === nodeId); if (!node) missing();
	let evidence = index.evidence.get(nodeId) ?? [];
	if (options.evidenceIds !== undefined) {
		if (!Array.isArray(options.evidenceIds) || options.evidenceIds.length < 1 || options.evidenceIds.length > 96 || options.evidenceIds.some(id => typeof id !== "string") || new Set(options.evidenceIds).size !== options.evidenceIds.length) invalid("Select valid, unique evidence identities.");
		const wanted = new Set(options.evidenceIds);
		if ([...wanted].some(id => !evidence.some(item => item.id === id))) missing();
		evidence = evidence.filter(item => wanted.has(item.id));
	}
	if (!evidence.length) missing();
	const edges = index.tree.edges.filter(edge => edge.from === nodeId || edge.to === nodeId).map(edge => ({ from: edge.from, to: edge.to }))
		.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
	const material = { chatId: record.id, node: { id: node.id, title: node.title, ...(typeof node.summary === "string" ? { summary: node.summary } : {}) }, edges, evidence };
	const snapshot: StudySourceSnapshot = { schemaVersion: 1, chatId: record.id, nodeId, nodeTitle: node.title,
		...(typeof node.summary === "string" ? { nodeSummary: node.summary } : {}), edges, sourceDigest: digest({ schemaVersion: 1, ...material }),
		capturedAt: (options.now?.() ?? new Date()).toISOString(), evidence };
	return validateStudySource(snapshot);
}

/** Pure form for a checkpoint coordinator that already captured a native
 * transcript prefix. It never reloads later turns or changes the chat. */
export function buildStudySourceSnapshot(record: ChatRecord, nodeId: string, options: { evidenceIds?: string[]; now?: () => Date } = {}): StudySourceSnapshot {
	assertChatId(record?.id);
	if (!Array.isArray(record.messages)) missing();
	return snapshotFromIndex(record, nodeId, buildIndex(record), options);
}
export function captureStudySource(input: StudySourceRequest, options: StudySourceOptions = {}): StudySourceSnapshot {
	assertChatId(input.chatId); assertNodeId(input.nodeId);
	const record = loadChat(input.chatId, options);
	return snapshotFromIndex(record, input.nodeId, buildIndex(record), { evidenceIds: input.evidenceIds, now: options.now });
}
export function listStudySourceNodes(chatId: string, options: StudySourceOptions = {}): StudySourceNodeList {
	const record = loadChat(chatId, options);
	if (record.tree === undefined) return { chatId: record.id, title: record.title, nodes: [] };
	const index = buildIndex(record);
	return { chatId: record.id, title: record.title, nodes: index.tree.nodes.map((node: PlanNode) => ({ nodeId: node.id, title: node.title, hasEvidence: (index.evidence.get(node.id)?.length ?? 0) > 0 })) };
}
export function inspectStudySource(snapshot: StudySourceSnapshot, options: StudySourceOptions = {}): StudySourceInspection {
	const accepted = validateStudySource(snapshot);
	try {
		const current = captureStudySource({ chatId: accepted.chatId, nodeId: accepted.nodeId, evidenceIds: accepted.evidence.map(item => item.id) }, options);
		return { status: current.sourceDigest === accepted.sourceDigest ? "current" : "stale", currentDigest: current.sourceDigest };
	} catch (error) {
		if (error instanceof StudyDomainError && (error.code === "source_missing" || error.code === "invalid_input")) return { status: "missing" };
		throw error;
	}
}
