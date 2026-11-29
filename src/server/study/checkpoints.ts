/** Turns the teacher's explicit, saved intent into a separate study proposal.
 * No progress is inferred from visited nodes, prose, or turn-settled alone.
 * This service never confirms a checkpoint and never calls a model. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ChatRecord } from "../../core/contracts.ts";
import type { ChatStore } from "../../core/ports.ts";
import { hasUnresolvedQuestion } from "../../core/native-messages.ts";
import { subscribe as subscribeToEvents, type ServerEventListener } from "../../core/events.ts";
import type { StudyCheckpoint, StudySourceSnapshot, StudyStore } from "../../core/study.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import {
	STUDY_CHECKPOINT_TOOL, studyCheckpointNodeId, studyCheckpointPlanFingerprint, readStudyCheckpointAcknowledgment,
	type StudyCheckpointAcknowledgment,
} from "../../agent/tools/study-checkpoint.ts";

const MAX_LEDGER_BYTES = 4 * 1024 * 1024;
const MAX_RECEIPTS = 10_000;
const MAX_INTENTS_PER_CHAT = 1_000;
const ID = /^[A-Za-z0-9_-]{1,180}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const RECEIPT_STATES = new Set(["pending", "proposed", "ignored"]);
const IGNORED_REASONS = new Set(["plan_changed", "pending_question", "evidence_missing", "source_missing"]);

export interface StudyCheckpointIntent {
	id: string;
	chatId: string;
	messageId: string;
	contentIndex: number;
	toolCallId: string;
	nodeId: string;
	planFingerprint: string;
	/** The matching native result is included; no later turn is captured. */
	throughMessageIndex: number;
}

interface IntentReceipt {
	state: "pending" | "proposed" | "ignored";
	processedAt: string;
	checkpointId?: string;
	reason?: "plan_changed" | "pending_question" | "evidence_missing" | "source_missing";
}
interface Ledger { schemaVersion: 1; receipts: Record<string, IntentReceipt> }
export interface StudyCheckpointProcessingResult {
	proposed: StudyCheckpoint[];
	ignored: Array<{ intentId: string; reason: NonNullable<IntentReceipt["reason"]> }>;
	failed: Array<{ intentId: string; code: "source_unavailable" | "storage_unavailable" | "notification_failed" }>;
}
export interface StudyCheckpointProposalContext {
	intentId: string;
	/** Recovered proposals must never authorize an automatic model request. */
	origin: "live" | "recovery";
}
export interface StudyCheckpointCoordinatorDependencies {
	directory: string;
	chatStore: Pick<ChatStore, "getChat" | "listChats">;
	studyStore: Pick<StudyStore, "proposeCheckpoint">;
	captureSource: (record: ChatRecord, nodeId: string) => StudySourceSnapshot;
	onProposed?: (checkpoint: StudyCheckpoint, context: StudyCheckpointProposalContext) => void | Promise<void>;
	subscribe?: (listener: ServerEventListener) => () => void;
	now?: () => Date;
}

function emptyResult(): StudyCheckpointProcessingResult { return { proposed: [], ignored: [], failed: [] }; }
function plain(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
function savedMessageId(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 240 && !value.startsWith("c_") && !/[\x00-\x1f\x7f]/.test(value);
}

/** The occurrence, not a potentially reused tool-call id, is the identity.
 * A result must belong to this assistant batch, before another assistant. */
export function savedStudyCheckpointIntents(record: ChatRecord): StudyCheckpointIntent[] {
	if (record.kind === "practice" || !ID.test(record.id) || !Array.isArray(record.messages)) return [];
	const intents: StudyCheckpointIntent[] = [];
	for (const [messageIndex, message] of record.messages.entries()) {
		if (!message || message.role !== "assistant" || !savedMessageId(message.id) || !Array.isArray(message.content) || ["error", "aborted", "pending", "length"].includes(message.stopReason)) continue;
		for (const [contentIndex, block] of message.content.entries()) {
			if (!block || block.type !== "toolCall" || block.name !== STUDY_CHECKPOINT_TOOL || typeof block.id !== "string" || block.id.length > 240 || /[\x00-\x1f\x7f]/.test(block.id) || block.argumentsError) continue;
			const nodeId = studyCheckpointNodeId(block.arguments);
			if (!nodeId || /[\x00-\x1f\x7f]/.test(nodeId)) continue;
			let throughMessageIndex = -1;
			let accepted: StudyCheckpointAcknowledgment | null = null;
			for (let index = messageIndex + 1; index < record.messages.length; index++) {
				const result = record.messages[index]!;
				if (!result || typeof result !== "object") continue;
				if (result.role === "assistant") break;
				if (result.role !== "toolResult" || result.toolName !== STUDY_CHECKPOINT_TOOL || result.toolCallId !== block.id) continue;
				// The first resolving result is authoritative. Never skip an error
				// to borrow a later successful result with the same native id.
				if (!result.isError && savedMessageId(result.id)) accepted = readStudyCheckpointAcknowledgment(result.details, nodeId);
				throughMessageIndex = index;
				break;
			}
			if (!accepted || throughMessageIndex < 0) continue;
			const id = createHash("sha256").update(JSON.stringify([record.id, message.id, contentIndex, block.id, nodeId])).digest("hex");
			intents.push({ id, chatId: record.id, messageId: message.id, contentIndex, toolCallId: block.id, nodeId,
				planFingerprint: accepted.planFingerprint, throughMessageIndex });
			if (intents.length > MAX_INTENTS_PER_CHAT) throw new Error("Too many saved checkpoint intents.");
		}
	}
	return intents;
}

function validateLedger(value: unknown): Ledger {
	if (!plain(value) || value.schemaVersion !== 1 || !plain(value.receipts) || Object.keys(value).some(key => key !== "schemaVersion" && key !== "receipts") || Object.keys(value.receipts).length > MAX_RECEIPTS) throw new Error("The checkpoint intent ledger is unavailable.");
	for (const [key, receipt] of Object.entries(value.receipts)) {
		if (!DIGEST.test(key) || !plain(receipt) || !RECEIPT_STATES.has(String(receipt.state)) || typeof receipt.processedAt !== "string" || !Number.isFinite(Date.parse(receipt.processedAt)) ||
			Object.keys(receipt).some(name => !["state", "processedAt", "checkpointId", "reason"].includes(name)) ||
			(receipt.checkpointId !== undefined && (typeof receipt.checkpointId !== "string" || !ID.test(receipt.checkpointId))) ||
			(receipt.reason !== undefined && !IGNORED_REASONS.has(String(receipt.reason))) ||
			(receipt.state === "proposed" && typeof receipt.checkpointId !== "string") || (receipt.state === "ignored" && typeof receipt.reason !== "string")) throw new Error("The checkpoint intent ledger is unavailable.");
	}
	return value as unknown as Ledger;
}

function requirePrivateDirectory(directory: string): void {
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	const status = fs.lstatSync(directory);
	if (!status.isDirectory() || status.isSymbolicLink()) throw new Error("The checkpoint intent directory is unavailable.");
	fs.chmodSync(directory, 0o700);
}
function readLedger(file: string): Ledger {
	let descriptor: number;
	try { descriptor = fs.openSync(/* turbopackIgnore: true */ file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, receipts: {} };
		throw new Error("The checkpoint intent ledger is unavailable.");
	}
	try {
		const stat = fs.fstatSync(descriptor);
		if (!stat.isFile() || stat.size > MAX_LEDGER_BYTES || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw new Error("The checkpoint intent ledger is unavailable.");
		return validateLedger(JSON.parse(fs.readFileSync(descriptor, "utf8")));
	} catch {
		// JSON parse errors may quote file contents; never expose them.
		throw new Error("The checkpoint intent ledger is unavailable.");
	} finally { fs.closeSync(descriptor); }
}
function saveLedger(file: string, ledger: Ledger): void {
	const data = JSON.stringify(ledger);
	if (Buffer.byteLength(data) > MAX_LEDGER_BYTES) throw new Error("The checkpoint intent ledger is full.");
	writeFileAtomicSync(file, data, { mode: 0o600 });
}

function sourceHasAnsweredEvidence(source: StudySourceSnapshot, record: ChatRecord, intent: StudyCheckpointIntent): boolean {
	if (source.chatId !== record.id || source.nodeId !== intent.nodeId || !DIGEST.test(source.sourceDigest) || !source.evidence.length) return false;
	const messages = new Map(record.messages.map(message => [message.id, message]));
	// Every reference must exist in the accepted prefix. Only the native source
	// adapter decides grading; we never accept a browser/model-supplied verdict.
	if (source.evidence.some(evidence => !messages.has(evidence.messageId) || (evidence.answerMessageId && !messages.has(evidence.answerMessageId)))) return false;
	return source.evidence.some(evidence => {
		if (!["native-question", "plugin-question", "practice"].includes(evidence.kind) || !evidence.answerMessageId || !evidence.toolCallId || !evidence.toolName) return false;
		const answer = messages.get(evidence.answerMessageId);
		return answer?.role === "toolResult" && !answer.isError && answer.toolCallId === evidence.toolCallId && answer.toolName === evidence.toolName;
	});
}

export function createStudyCheckpointCoordinator(deps: StudyCheckpointCoordinatorDependencies) {
	const directory = path.resolve(deps.directory);
	requirePrivateDirectory(directory);
	const file = path.join(directory, "checkpoint-intents.json");
	readLedger(file); // Fail closed on corruption; never silently replace receipts.
	const now = deps.now ?? (() => new Date());
	let unsubscribe: (() => void) | undefined;
	let stopped = false;
	let storageFailed = false;
	let tail = Promise.resolve();
	function save(ledger: Ledger) {
		try { saveLedger(file, ledger); }
		catch (error) { storageFailed = true; throw error; }
	}

	async function process(record: ChatRecord, origin: StudyCheckpointProposalContext["origin"]): Promise<StudyCheckpointProcessingResult> {
		const result = emptyResult();
		const intents = savedStudyCheckpointIntents(record);
		if (!intents.length) return result;
		// One profile-owning writer and this service's serialized queue keep
		// the receipt snapshot authoritative throughout this batch. Re-reading
		// the entire ledger per historical intent would grow quadratically.
		const ledger = readLedger(file);
		for (const intent of intents) {
			if (stopped) break;
			if (storageFailed) throw new Error("The checkpoint intent ledger must be repaired before restarting this capability.");
			const previous = Object.hasOwn(ledger.receipts, intent.id) ? ledger.receipts[intent.id] : undefined;
			if (previous && previous.state !== "pending") continue;
			if (!previous && Object.keys(ledger.receipts).length >= MAX_RECEIPTS) throw new Error("The checkpoint intent ledger is full.");
			// First admission is saved before source work. A crash or temporary
			// source failure may later recover the proposal, but cannot upgrade
			// that old intent into fresh authorization for an automatic call.
			const proposalOrigin = previous ? "recovery" : origin;
			if (!previous) {
				ledger.receipts[intent.id] = { state: "pending", processedAt: now().toISOString() };
				save(ledger);
			}
			const prefix: ChatRecord = { ...record, messages: record.messages.slice(0, intent.throughMessageIndex + 1) };
			let reason: IntentReceipt["reason"];
			if (studyCheckpointPlanFingerprint(record.tree, intent.nodeId) !== intent.planFingerprint) reason = "plan_changed";
			else if (hasUnresolvedQuestion(prefix.messages)) reason = "pending_question";
			let source: StudySourceSnapshot | undefined;
			if (!reason) {
				try {
					source = deps.captureSource(prefix, intent.nodeId);
					if (!sourceHasAnsweredEvidence(source, prefix, intent)) reason = "evidence_missing";
				} catch (error) {
					const code = (error as { code?: unknown })?.code;
					if (code === "source_missing" || code === "not_found") reason = "source_missing";
					else { result.failed.push({ intentId: intent.id, code: "source_unavailable" }); continue; }
				}
			}
			if (reason) {
				ledger.receipts[intent.id] = { state: "ignored", processedAt: now().toISOString(), reason };
				save(ledger);
				result.ignored.push({ intentId: intent.id, reason });
				continue;
			}
			let checkpoint: StudyCheckpoint;
			try {
				checkpoint = deps.studyStore.proposeCheckpoint(structuredClone(source!));
				// Persist before invoking an observer: a callback may enqueue work.
				// Recovered proposals carry recovery authority and never replay it.
				ledger.receipts[intent.id] = { state: "proposed", processedAt: now().toISOString(), checkpointId: checkpoint.id };
				save(ledger);
			} catch { result.failed.push({ intentId: intent.id, code: "storage_unavailable" }); continue; }
			result.proposed.push(checkpoint);
			if (!stopped) {
				try { await deps.onProposed?.(structuredClone(checkpoint), { intentId: intent.id, origin: proposalOrigin }); }
				catch { result.failed.push({ intentId: intent.id, code: "notification_failed" }); }
			}
		}
		return result;
	}
	function processChat(chatId: string, options: { origin?: StudyCheckpointProposalContext["origin"] } = {}): Promise<StudyCheckpointProcessingResult> {
		const run = tail.then(async () => {
			if (stopped || !ID.test(chatId)) return emptyResult();
			if (storageFailed) throw new Error("The checkpoint intent ledger must be repaired before restarting this capability.");
			const record = deps.chatStore.getChat(chatId);
			return record ? process(record, options.origin ?? "recovery") : emptyResult();
		});
		tail = run.then(() => undefined, () => undefined);
		return run;
	}
	return {
		processChat,
		start() {
			if (stopped || unsubscribe) return;
			unsubscribe = (deps.subscribe ?? subscribeToEvents)(event => {
				if (event.type !== "turn-settled") return;
				// A study failure must not break persistence, teaching, or SSE.
				void processChat(event.chatId, { origin: "live" }).catch(() => undefined);
			});
		},
		async reconcile(): Promise<StudyCheckpointProcessingResult> {
			const results = emptyResult();
			if (stopped) return results;
			for (const chat of deps.chatStore.listChats()) {
				const result = await processChat(chat.id, { origin: "recovery" });
				results.proposed.push(...result.proposed); results.ignored.push(...result.ignored); results.failed.push(...result.failed);
			}
			return results;
		},
		async drain() { await tail; },
		stop() { stopped = true; unsubscribe?.(); unsubscribe = undefined; },
	};
}

export type StudyCheckpointCoordinator = ReturnType<typeof createStudyCheckpointCoordinator>;
