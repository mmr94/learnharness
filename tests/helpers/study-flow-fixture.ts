/** Test-only complete study profile. It is restricted to a fresh temporary
 * directory and provides its own in-memory model; it cannot configure a real
 * provider or create a test backdoor in the application. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { CURRENT_CHAT_VERSION, type ChatRecord, type ChatSummary } from "../../src/core/contracts.ts";
import type { LhMessage } from "../../src/core/native-messages.ts";
import type { ModelCatalogResponse } from "../../src/core/contracts/models.ts";
import type { StudyGeneratedSheet, StudyGeneration, StudySourceSnapshot } from "../../src/core/study.ts";
import { studyCheckpointToolFor, STUDY_CHECKPOINT_TOOL } from "../../src/agent/tools/study-checkpoint.ts";
import { createStudyStore } from "../../src/store/study.ts";
import { createStudyCheckpointCoordinator } from "../../src/server/study/checkpoints.ts";
import { buildStudySourceSnapshot, captureStudySource } from "../../src/server/study/sources.ts";
import { createStudyGenerationService } from "../../src/server/study/generation.ts";
import { createStudyCardImportService } from "../../src/server/study/card-import.ts";
import { createShortReviewService } from "../../src/server/study/review.ts";
import { createFlashcardsAdapter, type FlashcardsPluginHost } from "../../src/server/study/flashcards.ts";

const require = createRequire(import.meta.url);
const { activate } = require("../../plugins/flashcards/src/backend.cjs") as { activate(context: unknown): void };
const model = { provider: "study-flow-offline-fixture", id: "never-a-real-provider" };

function assertTemporary(directory: string) {
	const resolved = path.resolve(directory);
	const roots = [os.tmpdir(), "/tmp"].filter(fs.existsSync).map(root => fs.realpathSync(root));
	const parent = fs.realpathSync(path.dirname(resolved));
	assert(roots.some(root => { const relative = path.relative(root, parent); return relative === "" || relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative); }), "Study fixture must remain below a temporary directory.");
	assert(!fs.existsSync(resolved), "Study fixture requires a fresh directory, never an existing personal profile.");
	fs.mkdirSync(resolved, { mode: 0o700 });
	return resolved;
}

export async function createNativeStudyFlowRecord(suffix: string, at: string): Promise<ChatRecord> {
	assert(/^[A-Za-z0-9_-]{1,40}$/.test(suffix));
	const teacherId = "m_teacher_" + suffix, answerId = "m_answer_" + suffix;
	const quizId = "quiz_" + suffix, checkpointCall = "checkpoint_" + suffix;
	const record: ChatRecord = {
		version: CURRENT_CHAT_VERSION, id: "chat_study_flow_" + suffix,
		title: "Validation locale — Tension électrique — " + suffix,
		createdAt: at, updatedAt: at,
		tree: { version: 1, nodes: [{ id: "voltage", title: "Tension électrique", summary: "Comparer le potentiel de deux points." }, { id: "current", title: "Courant électrique" }], edges: [{ from: "voltage", to: "current" }] },
		messages: [
			{ ...fauxAssistantMessage([
				fauxToolCall("send_to_user", { message: "Une tension compare le potentiel électrique de deux points. Le voltmètre se branche entre ces deux points, en parallèle." }, { id: "output_" + suffix }),
				fauxToolCall("quiz", { nodeId: "voltage", type: "check", question: "Que compare une tension ?", options: [{ value: "a", label: "Le potentiel de deux points" }, { value: "b", label: "Deux courants" }], correctAnswer: "a", explanation: "Une différence de potentiel concerne deux points." }, { id: quizId }),
			], { stopReason: "toolUse" }), id: teacherId } as LhMessage,
			{ role: "toolResult", id: answerId, toolCallId: quizId, toolName: "quiz", isError: false, timestamp: Date.parse(at), content: [{ type: "text", text: "Réponse native de validation." }],
				details: { kind: "quiz", questionText: "Que compare une tension ?", answers: [{ index: 0, label: "Le potentiel de deux points" }], dontKnow: false, correct: true, explanation: "Une différence de potentiel concerne deux points.", answeredAt: at } } as unknown as LhMessage,
		],
	};
	const acknowledgment = await studyCheckpointToolFor({ chatId: record.id, chatStore: { getChat: id => id === record.id ? record : null } }).execute(checkpointCall, { nodeId: "voltage" });
	assert(!acknowledgment.isError);
	record.messages.push({ ...fauxAssistantMessage([fauxToolCall(STUDY_CHECKPOINT_TOOL, { nodeId: "voltage" }, { id: checkpointCall })], { stopReason: "toolUse" }), id: "m_checkpoint_" + suffix } as LhMessage);
	record.messages.push({ role: "toolResult", id: "m_checkpoint_result_" + suffix, toolCallId: checkpointCall, toolName: STUDY_CHECKPOINT_TOOL, isError: false, timestamp: Date.parse(at), content: [{ type: "text", text: "Étape proposée, confirmation encore requise." }], details: acknowledgment.details } as unknown as LhMessage);
	return record;
}

export function studyFlowResult(source: StudySourceSnapshot): StudyGeneratedSheet {
	const evidenceIds = source.evidence.map(item => item.id);
	return {
		title: "Validation locale — Mesurer une tension",
		objective: "Expliquer et réaliser une mesure entre deux points.",
		essentialIdea: "Une tension est une différence de potentiel électrique entre deux points.",
		method: "1. Choisir les deux points.\n2. Brancher le voltmètre en parallèle.\n3. Préciser le sens de la mesure.",
		workedExample: "Une pile est mesurée entre sa borne positive et sa borne négative. Le signe change si les deux sondes sont inversées.",
		pitfalls: ["Confondre tension et courant.", "Placer le voltmètre en série plutôt qu’entre les deux points."],
		recallQuestion: "Pourquoi faut-il préciser deux points pour parler d’une tension ?",
		transferExercise: "Dessiner une mesure de tension aux bornes d’une résistance et indiquer les deux sondes.",
		cards: [
			{ question: "Que compare une tension ?", answer: "Le potentiel électrique de deux points.", evidenceIds },
			{ question: "Comment branche-t-on un voltmètre ?", answer: "En parallèle, entre les deux points dont on compare le potentiel.", evidenceIds },
		],
	};
}

function offlineCatalog(): ModelCatalogResponse {
	return {
		models: [{ ...model, name: "Fixture hors réseau", reasoning: false, input: ["text"], supportedLevels: ["off"], cost: null, contextWindow: 32000, maxTokens: 4096 }],
		providers: [{ id: model.provider, keyPresent: true, envVar: "" }], defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
		slots: { strong: null, cheap: { model }, vision: null },
	};
}

function nativeFlashcards(directory: string) {
	const controller = new AbortController();
	const handlers = new Map<string, (input?: unknown) => unknown>();
	const cleanups: Array<() => void> = [];
	const noInference = () => { throw new Error("Native Flashcards must never request a model in the study-flow fixture."); };
	activate({ dataDirectory: directory, signal: controller.signal,
		learning: { graph: () => ({ propositions: [], chains: [], sessions: {}, fileSources: {} }) },
		workers: { register: () => () => {}, list: () => [], start: noInference, get: noInference, wait: noInference, subscribe: noInference },
		inference: { catalog: noInference }, events: { emit() {} },
		handle(operation: string, handler: (input?: unknown) => unknown) { handlers.set(operation, handler); },
		cleanup(stop: () => void) { cleanups.push(stop); },
	});
	const host: FlashcardsPluginHost = { async call(plugin, operation, input) {
		assert.equal(plugin, "flashcards"); const handler = handlers.get(operation); assert(handler, "Missing native operation " + operation); return handler(input);
	} };
	return { adapter: createFlashcardsAdapter({ getHost: () => host }), dispose() { cleanups.reverse().forEach(stop => stop()); controller.abort(); } };
}

export interface StudyFlowFixtureOptions {
	directory: string;
	suffix: string;
	produce?: (source: StudySourceSnapshot, call: number, context: TranscriptContext) => unknown | Promise<unknown>;
}

export async function createStudyFlowFixture(options: StudyFlowFixtureOptions) {
	const directory = assertTemporary(options.directory);
	const dataDirectory = path.join(directory, "data");
	fs.mkdirSync(path.join(dataDirectory, "chats"), { recursive: true, mode: 0o700 });
	fs.writeFileSync(path.join(directory, "auth.json"), "{}\n", { mode: 0o600 });
	let clockMs = Date.now(), bootSequence = 1, disposed = false;
	const now = () => new Date(clockMs);
	let record = await createNativeStudyFlowRecord(options.suffix, now().toISOString());
	const persistChat = () => fs.writeFileSync(path.join(dataDirectory, "chats", record.id + ".json"), JSON.stringify(record, null, "\t"), { mode: 0o600 });
	persistChat();
	const source = (chatId: string, nodeId: string, evidenceIds?: string[]) => captureStudySource({ chatId, nodeId, evidenceIds }, { getChat: id => id === record.id ? record : null, now });
	let study = createStudyStore({ directory: path.join(dataDirectory, "study"), now });
	const calls: Array<{ context: TranscriptContext; sourceDigest: string }> = [];
	const createGeneration = () => createStudyGenerationService({
		directory: path.join(dataDirectory, "study", "generation"), store: study, resolveSource: source, backgroundAllowed: () => true,
		inferenceDeps: { catalog: offlineCatalog, providerKeyPresent: () => true,
			engineForSpec: () => ({ model: { ...model, api: "fixture" } as never, level: "off", streamFn: (_model, context, request) => {
				const stream = new AssistantMessageEventStream();
				const accepted = study.listCheckpoints().items.find(item => item.status === "confirmed")?.source;
				assert(accepted, "Generation fixture requires a confirmed native checkpoint.");
				const index = calls.length; calls.push({ context, sourceDigest: accepted.sourceDigest });
				const message = (value: unknown, aborted = false): AssistantMessage => ({ role: "assistant", api: "fixture" as never, provider: model.provider, model: model.id, timestamp: clockMs,
					stopReason: aborted ? "aborted" : "toolUse", usage: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					content: aborted ? [] : [{ type: "toolCall", id: "study_flow_result_" + index, name: "submit_result", arguments: { result: value } as never }] });
				const abort = () => { const output = message(null, true); stream.push({ type: "error", reason: "aborted", error: output }); stream.end(output); };
				request?.signal?.addEventListener("abort", abort, { once: true });
				void Promise.resolve().then(() => options.produce ? options.produce(accepted, index, context) : studyFlowResult(accepted)).then(value => {
					if (request?.signal?.aborted) return;
					const output = message(value); stream.push({ type: "done", reason: "toolUse", message: output }); stream.end(output);
				}).finally(() => request?.signal?.removeEventListener("abort", abort));
				return stream;
			} }),
		},
	});
	const createCoordinator = () => createStudyCheckpointCoordinator({ directory: path.join(dataDirectory, "study", "checkpoints"), studyStore: study,
		chatStore: { getChat: id => id === record.id ? record : null, listChats: () => [{ id: record.id, title: record.title, createdAt: record.createdAt, updatedAt: record.updatedAt } as ChatSummary] },
		captureSource: (chat, nodeId) => buildStudySourceSnapshot(chat, nodeId, { now }), subscribe: () => () => {}, now,
	});
	let native = nativeFlashcards(path.join(dataDirectory, "core-plugin-data", "flashcards"));
	const createCards = () => createStudyCardImportService({ directory: path.join(dataDirectory, "study", "card-links"), study, flashcards: native.adapter, now });
	const createReview = () => createShortReviewService({ directory: path.join(dataDirectory, "study", "reviews"), flashcards: native.adapter, now: () => clockMs, runtimeId: "flow_" + options.suffix + "_" + bootSequence });
	let cards = createCards(), reviews = createReview(), coordinator = createCoordinator(), generations = createGeneration();
	return {
		directory, dataDirectory, calls, source,
		get record() { return structuredClone(record); },
		get study() { return study; }, get cards() { return cards; }, get reviews() { return reviews; },
		get coordinator() { return coordinator; }, get generations() { return generations; },
		get flashcards() { return native.adapter; },
		nativeDisk() { return JSON.parse(fs.readFileSync(path.join(dataDirectory, "core-plugin-data", "flashcards", "flashcards.json"), "utf8")); },
		updateRecord(update: (value: ChatRecord) => void) { update(record); persistChat(); },
		advance(milliseconds: number) { assert(Number.isSafeInteger(milliseconds) && milliseconds >= 0); clockMs += milliseconds; },
		async generate(requestId = "flow_generate") {
			const processing = await coordinator.processChat(record.id, { origin: "live" });
			assert.equal(processing.failed.length, 0); assert.equal(processing.ignored.length, 0);
			const checkpoint = study.listCheckpoints().items[0]!;
			assert(checkpoint, "A real native intent must propose the checkpoint.");
			const confirmed = checkpoint.status === "confirmed" ? checkpoint : study.confirmCheckpoint({ id: checkpoint.id, expectedRevision: checkpoint.revision });
			const existing = study.findSheetForSource(record.id, "voltage");
			return generations.start({ checkpointId: confirmed.id, expectedCheckpointRevision: confirmed.revision, expectedSheetRevision: existing?.revision ?? null, requestId, purpose: "manual" });
		},
		async settle(generationId: string): Promise<StudyGeneration> {
			for (let attempt = 0; attempt < 200; attempt++) {
				await new Promise<void>(resolve => setImmediate(resolve));
				const current = await generations.get(generationId);
				if (current && !["queued", "running"].includes(current.state)) return current;
			}
			throw new Error("The offline generation fixture did not settle.");
		},
		async restart() {
			coordinator.stop(); await coordinator.drain(); await generations.dispose(); native.dispose();
			bootSequence++; study = createStudyStore({ directory: path.join(dataDirectory, "study"), now });
			native = nativeFlashcards(path.join(dataDirectory, "core-plugin-data", "flashcards"));
			cards = createCards(); reviews = createReview(); coordinator = createCoordinator(); generations = createGeneration();
		},
		async dispose() { if (disposed) return; disposed = true; coordinator.stop(); await coordinator.drain(); await generations.dispose(); native.dispose(); },
	};
}

/** Prepare reproducible data only; a compiled app will enable the real bundled
 * Flashcards plugin through its native HTTP setting before querying readiness. */
export async function seedStudyFlowBrowserProfile(directory: string) {
	const fixture = await createStudyFlowFixture({ directory, suffix: "browser_qa" });
	try {
		const accepted = await fixture.generate(); const ready = await fixture.settle(accepted.id);
		assert.equal(ready.state, "ready"); assert(ready.appliedSheetId);
		const sheet = fixture.study.getSheet(ready.appliedSheetId)!;
		const imported = await fixture.cards.import({ sheetId: sheet.id, sheetVersion: sheet.version, expectedSheetRevision: sheet.revision, requestId: "browser_cards" });
		assert.equal(imported.status, "ready");
		return { profile: fixture.directory, dataDirectory: fixture.dataDirectory, authFile: path.join(fixture.directory, "auth.json"), chatId: fixture.record.id, sheetId: sheet.id,
			paths: { library: "/study", sheet: "/study/" + sheet.id, review: "/review?sheetId=" + encodeURIComponent(sheet.id), source: "/chat/" + fixture.record.id } };
	} finally { await fixture.dispose(); }
}
