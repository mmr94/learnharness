/** Profile-owned study-sheet generation. Native workers own model execution and
 * durable results; the study store owns acceptance, revisions and publication. */
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createPluginWorkerService, type PluginWorkerRequestMetadata } from "../../agent/plugin-workers.ts";
import { connectionBackgroundAllowed } from "../../agent/subscription-connections.ts";
import { studySheetPrompt, studySheetTaskInput, studySheetWorkerDefinition, validateStudySheetResult, type StudySheetTaskInput } from "../../agent/study-sheet-generator.ts";
import { STUDY_GENERATOR_VERSION, StudyDomainError, type StudyGeneration, type StudySourceSnapshot, type StudyStore } from "../../core/study.ts";
import type { PluginModelSpec } from "../../core/plugin-agents.ts";
import type { PluginTaskSnapshot } from "../../core/plugin-workers.ts";
import { createPluginTaskRecordStore } from "../../store/plugin-task-records.ts";
import { createPluginInference, type PluginInferenceDeps } from "../plugin-inference.ts";
import { createStudyGenerationQueue, type StudyGenerationAdmission } from "./generation-queue.ts";

export interface StudyGenerationProblem { code: string; message: string }
export interface StudyGenerationAvailability { model: PluginModelSpec | null; problem?: StudyGenerationProblem; maxOutputTokens?: number }
export interface StudyGenerationStart {
	checkpointId: string;
	expectedCheckpointRevision: number;
	expectedSheetRevision: number | null;
	requestId: string;
	purpose: "manual" | "automatic";
	replaceEdited?: boolean;
	regenerate?: boolean;
	locale?: "fr" | "en";
}
export interface StudyGenerationDependencies {
	/** Fixed private profile directory; never supplied by a browser request. */
	directory: string;
	store: StudyStore;
	resolveSource(chatId: string, nodeId: string, evidenceIds?: string[]): StudySourceSnapshot | Promise<StudySourceSnapshot>;
	signal?: AbortSignal;
	onChange?(generation: StudyGeneration): void;
	/** Complete off-network inference seam, shared with the native adapter. */
	inferenceDeps?: PluginInferenceDeps;
	backgroundAllowed?(provider: string): boolean;
}
const PROBLEMS = {
	automation_disabled: "Automatic sheet generation is disabled.",
	model_required: "Configure the economical model before creating a practical sheet.",
	provider_required: "Connect the selected AI provider before creating a practical sheet.",
	model_unavailable: "The selected economical model is unavailable. Review your model settings.",
	model_changed: "The selected economical model changed. Start a new generation attempt.",
	background_consent_required: "Allow background use of this AI connection before enabling automatic sheets.",
	queue_full: "The practical sheet queue is full. Retry after another sheet finishes.",
	sheet_changed: "The practical sheet changed while this generation was waiting. Review it before retrying.",
	manual_edit: "An existing manual edit requires an explicit regeneration.",
	archived: "Restore this practical sheet before generating a new version.",
	source_changed: "The accepted checkpoint or its source changed. Review the checkpoint before retrying.",
	source_too_large: "The selected checkpoint is too large. Select a smaller learning step.",
	interrupted: "Sheet generation was interrupted. Retry explicitly when you are ready.",
	cancelled: "Sheet generation was cancelled.",
	generation_failed: "The AI could not create this sheet. Review your connection and retry.",
} as const;
type ProblemCode = keyof typeof PROBLEMS;
const problem = (code: ProblemCode): StudyGenerationProblem => ({ code, message: PROBLEMS[code] });
class AdmissionError extends Error {
	constructor(readonly problem: StudyGenerationProblem) { super(problem.message); }
}
const requestId = (generationId: string) => `${STUDY_GENERATOR_VERSION}:${generationId}`;
const final = (task: PluginTaskSnapshot) => !["queued", "running"].includes(task.status);
const clone = <T>(value: T): T => structuredClone(value);
const sameModel = (a: PluginModelSpec, b: PluginModelSpec) => a.provider === b.provider && a.id === b.id && a.thinkingLevel === b.thinkingLevel;
const sourceIdentity = ({ capturedAt: _capturedAt, ...source }: StudySourceSnapshot) => source;

export function createStudyGenerationService(deps: StudyGenerationDependencies) {
	const lifetime = new AbortController();
	const signal = deps.signal ? AbortSignal.any([lifetime.signal, deps.signal]) : lifetime.signal;
	const directory = path.resolve(/* turbopackIgnore: true */ deps.directory);
	const inference = createPluginInference({ signal, dataDirectory: directory }, deps.inferenceDeps);
	const queue = createStudyGenerationQueue(path.join(/* turbopackIgnore: true */ directory, "queue"));
	const applying = new Map<string, Promise<StudyGeneration | null>>();
	const taskIndex = new Map<string, string>();
	const activeTasks = new Set<string>();
	let disposed = false;
	let closing = false;
	let booted = false;
	let position = 0;
	let pumpScheduled = false;
	let acceptance = Promise.resolve();
	const open = () => { if (disposed || closing || signal.aborted) throw new StudyDomainError("storage_unavailable", "Study sheet generation is unavailable."); };
	const emit = (generation: StudyGeneration) => { try { deps.onChange?.(clone(generation)); } catch { /* Observers do not own generation. */ } };
	const allGenerations = () => {
		const result: StudyGeneration[] = [];
		for (let offset = 0; ; offset += 50) {
			const page = deps.store.listGenerations({ offset, limit: 50 }); result.push(...page.items);
			if (offset + page.items.length >= page.total || page.items.length === 0) return result;
		}
	};
	const availability = async (purpose: "manual" | "automatic"): Promise<StudyGenerationAvailability> => {
		open();
		if (purpose === "automatic" && !deps.store.getPreferences().automaticGeneration) return { model: null, problem: problem("automation_disabled") };
		const catalog = await inference.inference.catalog(); open();
		const pin = catalog.slots.cheap;
		if (!pin?.model) return { model: null, problem: problem("model_required") };
		const selected = catalog.models.find(entry => entry.provider === pin.model.provider && entry.id === pin.model.id);
		if (!selected || pin.thinkingLevel && !selected.supportedLevels.includes(pin.thinkingLevel)) return { model: null, problem: problem("model_unavailable") };
		if (!catalog.providers.some(entry => entry.id === pin.model.provider && entry.keyPresent)) return { model: null, problem: problem("provider_required") };
		if (purpose === "automatic" && !(deps.backgroundAllowed ?? connectionBackgroundAllowed)(pin.model.provider)) return { model: null, problem: problem("background_consent_required") };
		return { model: { ...pin.model, ...(pin.thinkingLevel === undefined ? {} : { thinkingLevel: pin.thinkingLevel }) },
			maxOutputTokens: Math.min(4096, Number.isSafeInteger(selected.maxTokens) && selected.maxTokens! > 0 ? selected.maxTokens! : 4096) };
	};
	const boundGeneration = (task: PluginTaskSnapshot | PluginWorkerRequestMetadata) => {
		const input = studySheetTaskInput(task.input);
		const generation = deps.store.getGeneration(input.generationId);
		const checkpoint = generation && deps.store.getCheckpoint(generation.checkpointId);
		const admission = generation && queue.get(generation.id);
		if (!generation || !checkpoint || task.definitionId !== STUDY_GENERATOR_VERSION || task.requestId !== requestId(generation.id) || generation.generatorVersion !== STUDY_GENERATOR_VERSION
			|| generation.taskId && generation.taskId !== task.id || input.sourceRevision !== generation.sourceRevision
			|| input.expectedSheetRevision !== generation.expectedSheetRevision || input.source.sourceDigest !== generation.sourceDigest
			|| !admission || !sameModel(admission.model, task.model) || admission.locale !== input.locale
			|| !isDeepStrictEqual(sourceIdentity(input.source), sourceIdentity(checkpoint.source))
			|| task.purpose !== (generation.purpose === "automatic" ? "background" : "user")) throw new AdmissionError(problem("source_changed"));
		return { generation, checkpoint, input };
	};
	const authorize = async (task: PluginWorkerRequestMetadata) => {
		open();
		const { generation, checkpoint, input } = boundGeneration(task);
		if (!["queued", "running"].includes(generation.state) || checkpoint.status !== "confirmed" || checkpoint.revision !== generation.sourceRevision) throw new AdmissionError(problem("source_changed"));
		const current = await deps.resolveSource(input.source.chatId, input.source.nodeId, input.source.evidence.map(item => item.id)); open();
		if (current.sourceDigest !== generation.sourceDigest) throw new AdmissionError(problem("source_changed"));
		// Source IO can yield while the economical slot or its consent changes.
		// Resolve authority after that wait, then reread synchronous domain state.
		const selected = await availability(generation.purpose); open();
		if (selected.problem) throw new AdmissionError(selected.problem);
		if (!selected.model || !sameModel(selected.model, task.model)) throw new AdmissionError(problem("model_changed"));
		const latest = boundGeneration(task);
		if (!["queued", "running"].includes(latest.generation.state) || latest.checkpoint.status !== "confirmed"
			|| latest.checkpoint.revision !== latest.generation.sourceRevision || current.sourceDigest !== latest.generation.sourceDigest) throw new AdmissionError(problem("source_changed"));
		if (generation.purpose === "automatic" && !deps.store.getPreferences().automaticGeneration) throw new AdmissionError(problem("automation_disabled"));
	};
	const workers = createPluginWorkerService({
		store: createPluginTaskRecordStore(path.join(/* turbopackIgnore: true */ directory, "tasks")),
		engineFor: inference.engineFor, onUsage: inference.onUsage, signal, beforeRequest: authorize,
		onChange(metadata) {
			if (metadata.status === "queued" || metadata.status === "running") activeTasks.add(metadata.id); else activeTasks.delete(metadata.id);
			const terminal = metadata.status !== "queued" && metadata.status !== "running";
			queueMicrotask(() => { if (!disposed) void applyTask(metadata.id).catch(() => { /* Result remains durable; get/reconcile exposes its error. */ }).finally(() => { if (terminal) schedulePump(); }); });
		},
	});
	workers.register(studySheetWorkerDefinition());
	for (const task of workers.list()) taskIndex.set(task.requestId, task.id);
	const taskFor = (generation: StudyGeneration) => { const id = taskIndex.get(requestId(generation.id)); return id ? workers.get(id) : undefined; };
	const safeFailure = (task: PluginTaskSnapshot): StudyGenerationProblem => {
		if (task.status === "cancelled") return problem("cancelled");
		if (task.status === "interrupted") return problem("interrupted");
		const known = Object.entries(PROBLEMS).find(([, message]) => task.error?.message === message);
		return known ? problem(known[0] as ProblemCode) : problem("generation_failed");
	};
	function applyTask(taskId: string): Promise<StudyGeneration | null> {
		const active = applying.get(taskId); if (active) return active;
		const operation = (async () => {
			open();
			const task = workers.get(taskId);
			const { generation, input } = boundGeneration(task);
			if (generation.appliedSheetId || ["blocked", "failed", "cancelled", "interrupted"].includes(generation.state)) return generation;
			if (task.status === "succeeded") {
				validateStudySheetResult(task.result, input.source);
				let currentSourceDigest: string | null = null;
				try { currentSourceDigest = (await deps.resolveSource(input.source.chatId, input.source.nodeId, input.source.evidence.map(item => item.id))).sourceDigest; } catch { /* Preserve a ready result; never publish against missing sources. */ }
				open();
				const latest = deps.store.getGeneration(generation.id);
				if (!latest) throw new StudyDomainError("not_found", "The generation was not found.");
				if (latest.appliedSheetId || ["blocked", "failed", "cancelled", "interrupted"].includes(latest.state)) return latest;
				const committed = deps.store.commitGeneratedSheet({ generationId: generation.id, result: task.result, taskId, currentSourceDigest });
				emit(committed.generation); return committed.generation;
			}
			if (generation.state === "ready" || ["failed", "cancelled", "interrupted"].includes(generation.state)) return generation;
			if (generation.state === task.status && generation.taskId === taskId) return generation;
			const changed = deps.store.updateGeneration({ id: generation.id, state: task.status, taskId, ...(final(task) ? { error: safeFailure(task) } : {}) });
			emit(changed); return changed;
		})().finally(() => { applying.delete(taskId); });
		applying.set(taskId, operation); return operation;
	}
	const waiting = () => allGenerations().filter(generation => generation.state === "queued" && !taskFor(generation))
		.map(generation => ({ generation, admission: queue.get(generation.id) }))
		.sort((a, b) => (a.admission?.position ?? Number.MAX_SAFE_INTEGER) - (b.admission?.position ?? Number.MAX_SAFE_INTEGER) || a.generation.createdAt.localeCompare(b.generation.createdAt));
	function block(generation: StudyGeneration, error: StudyGenerationProblem) {
		const current = deps.store.getGeneration(generation.id);
		if (!current || current.state !== "queued") return;
		const changed = deps.store.updateGeneration({ id: generation.id, state: "blocked", error }); emit(changed);
	}
	async function dispatch(generation: StudyGeneration, admission: StudyGenerationAdmission) {
		const checkpoint = deps.store.getCheckpoint(generation.checkpointId);
		if (!checkpoint || checkpoint.status !== "confirmed" || checkpoint.revision !== generation.sourceRevision || checkpoint.source.sourceDigest !== generation.sourceDigest) { block(generation, problem("source_changed")); return; }
		let currentSource: StudySourceSnapshot;
		try { currentSource = await deps.resolveSource(checkpoint.source.chatId, checkpoint.source.nodeId, checkpoint.source.evidence.map(item => item.id)); }
		catch { block(generation, problem("source_changed")); return; }
		open();
		if (currentSource.sourceDigest !== generation.sourceDigest) { block(generation, problem("source_changed")); return; }
		const selected = await availability(generation.purpose); open();
		if (selected.problem) { block(generation, selected.problem); return; }
		if (!selected.model || !sameModel(selected.model, admission.model)) { block(generation, problem("model_changed")); return; }
		const latestCheckpoint = deps.store.getCheckpoint(generation.checkpointId);
		if (!latestCheckpoint || latestCheckpoint.status !== "confirmed" || latestCheckpoint.revision !== generation.sourceRevision
			|| latestCheckpoint.source.sourceDigest !== currentSource.sourceDigest) { block(generation, problem("source_changed")); return; }
		const sheet = deps.store.findSheetForSource(checkpoint.source.chatId, checkpoint.source.nodeId);
		if ((sheet?.revision ?? null) !== generation.expectedSheetRevision) { block(generation, problem("sheet_changed")); return; }
		if (sheet?.archivedAt) { block(generation, problem("archived")); return; }
		if (sheet?.origin === "manual" && !generation.replaceEdited) { block(generation, problem("manual_edit")); return; }
		if (generation.purpose === "automatic" && !deps.store.getPreferences().automaticGeneration) { block(generation, problem("automation_disabled")); return; }
		if (deps.store.getGeneration(generation.id)?.state !== "queued") return;
		const taskInput: StudySheetTaskInput = { generationId: generation.id, sourceRevision: checkpoint.revision,
			expectedSheetRevision: generation.expectedSheetRevision, locale: admission.locale, source: clone(checkpoint.source) };
		try {
			const task = workers.start(STUDY_GENERATOR_VERSION, { requestId: requestId(generation.id), input: taskInput,
				prompt: studySheetPrompt(taskInput), model: admission.model, purpose: generation.purpose === "automatic" ? "background" : "user",
				maxTurns: 3, timeoutMs: 120000, options: { timeoutMs: 120000, maxRetries: 0, maxTokens: Math.min(admission.maxOutputTokens, selected.maxOutputTokens!) },
			});
			taskIndex.set(task.requestId, task.id);
			const changed = deps.store.updateGeneration({ id: generation.id, state: "queued", taskId: task.id }); emit(changed);
		} catch (error) {
			if (taskFor(generation)) throw error;
			const changed = deps.store.updateGeneration({ id: generation.id, state: "failed", error: problem("generation_failed") }); emit(changed);
		}
	}
	async function pumpQueue() {
		open();
		while (activeTasks.size === 0) {
			const next = waiting()[0]; if (!next) return;
			if (!next.admission) {
				const changed = deps.store.updateGeneration({ id: next.generation.id, state: "interrupted", error: problem("interrupted") }); emit(changed); continue;
			}
			await dispatch(next.generation, next.admission);
		}
	}
	function schedulePump() {
		if (!booted || disposed || closing || signal.aborted || pumpScheduled) return;
		pumpScheduled = true;
		queueMicrotask(() => { pumpScheduled = false; if (!disposed) void serial(pumpQueue).catch(() => { /* Explicit get/reconcile exposes storage errors; no blind retries. */ }); });
	}
	async function reconcileAll(interruptPending = false) {
		open();
		for (const generation of allGenerations()) {
			if (generation.appliedSheetId || ["blocked", "failed", "cancelled", "interrupted"].includes(generation.state)) continue;
			const task = taskFor(generation);
			if (task) {
				if (!final(task) && generation.purpose === "automatic" && !deps.store.getPreferences().automaticGeneration) workers.cancel(task.id);
				await applyTask(task.id);
			} else if (interruptPending && (generation.state === "queued" || generation.state === "running")) {
				const changed = deps.store.updateGeneration({ id: generation.id, state: "interrupted", error: problem("interrupted") }); emit(changed);
			} else if (!task && generation.state === "queued" && generation.purpose === "automatic" && !deps.store.getPreferences().automaticGeneration) {
				block(generation, problem("automation_disabled"));
			}
		}
	}
	// Bootstrap reconciles persisted acceptances and successful unapplied results.
	// It never starts or replays a model call.
	const ready = Promise.resolve().then(async () => { await reconcileAll(true); booted = true; });
	void ready.catch(() => {});
	const serial = <T>(work: () => Promise<T>): Promise<T> => {
		const next = acceptance.then(work, work); acceptance = next.then(() => {}, () => {}); return next;
	};
	return {
		availability,
		async start(input: StudyGenerationStart): Promise<StudyGeneration> {
			await ready;
			return serial(async () => {
				open();
				const previous = allGenerations().find(item => item.attemptId === input.requestId);
				if (previous) {
					if (previous.checkpointId !== input.checkpointId || previous.sourceRevision !== input.expectedCheckpointRevision || previous.expectedSheetRevision !== input.expectedSheetRevision
						|| previous.purpose !== input.purpose || previous.replaceEdited !== (input.replaceEdited ?? false) || previous.regenerate !== (input.regenerate ?? false)) {
						throw new StudyDomainError("conflict", "This generation request was already used for different work.");
					}
					const task = taskFor(previous); return task ? (await applyTask(task.id))! : previous;
				}
				const selected = await availability(input.purpose); open();
				const checkpoint = deps.store.getCheckpoint(input.checkpointId);
				if (!checkpoint) throw new StudyDomainError("not_found", "The checkpoint was not found.");
				if (checkpoint.status !== "confirmed") throw new StudyDomainError("invalid_input", "Confirm the learning checkpoint before creating its practical sheet.");
				if (checkpoint.revision !== input.expectedCheckpointRevision) throw new StudyDomainError("conflict", "The checkpoint changed. Reload it before creating a sheet.");
				const current = await deps.resolveSource(checkpoint.source.chatId, checkpoint.source.nodeId, checkpoint.source.evidence.map(item => item.id)); open();
				if (current.sourceDigest !== checkpoint.source.sourceDigest) throw new StudyDomainError("source_stale", PROBLEMS.source_changed);
				let blocked = selected.problem;
				const active = activeTasks.size > 0;
				if (!blocked && waiting().length >= (active ? 10 : 11)) blocked = problem("queue_full");
				if (Buffer.byteLength(JSON.stringify(checkpoint.source), "utf8") > 128 * 1024) blocked = problem("source_too_large");
				const accepted = deps.store.acceptGeneration({ checkpointId: checkpoint.id, sourceDigest: current.sourceDigest, sourceRevision: checkpoint.revision,
					expectedSheetRevision: input.expectedSheetRevision, attemptId: input.requestId, purpose: input.purpose,
					replaceEdited: input.replaceEdited, regenerate: input.regenerate, ...(blocked ? { blockedReason: blocked } : {}),
				});
				if (accepted.replayed || accepted.generation.state === "blocked") return accepted.generation;
				try {
					queue.save({ schemaVersion: 1, generationId: accepted.generation.id, position: ++position,
						model: selected.model!, locale: input.locale ?? "fr", maxOutputTokens: selected.maxOutputTokens! });
				} catch (error) {
					const changed = deps.store.updateGeneration({ id: accepted.generation.id, state: "failed", error: problem("generation_failed") }); emit(changed); throw error;
				}
				emit(accepted.generation);
				await pumpQueue();
				return deps.store.getGeneration(accepted.generation.id)!;
			});
		},
		async get(id: string): Promise<StudyGeneration | null> {
			await ready; open(); const generation = deps.store.getGeneration(id); if (!generation) return null;
			if (generation.appliedSheetId || ["blocked", "failed", "cancelled", "interrupted"].includes(generation.state)) return generation;
			const task = taskFor(generation);
			if (!task && generation.state === "queued") {
				let admission: StudyGenerationAdmission | null;
				try { admission = queue.get(generation.id); }
				catch { throw new StudyDomainError("storage_unavailable", "The practical sheet queue could not be read. Existing records were preserved."); }
				if (!admission) {
					const interrupted = deps.store.updateGeneration({ id, state: "interrupted", error: problem("interrupted") }); emit(interrupted); return interrupted;
				}
			}
			return task ? applyTask(task.id) : generation;
		},
		async cancel(id: string): Promise<StudyGeneration> {
			await ready; open(); const generation = deps.store.getGeneration(id);
			if (!generation) throw new StudyDomainError("not_found", "The generation was not found.");
			if (!["blocked", "queued", "running"].includes(generation.state)) return generation;
			// Publication can still be waiting on source IO after native success.
			// Commit the user's cancellation before observing or waiting for that task.
			const changed = deps.store.updateGeneration({ id, state: "cancelled", error: problem("cancelled") }); emit(changed);
			const task = taskFor(generation);
			if (task && !final(task)) workers.cancel(task.id);
			schedulePump(); return changed;
		},
		async reconcile(): Promise<void> { await ready; await reconcileAll(); await serial(pumpQueue); },
		async dispose(): Promise<void> {
			if (disposed || closing) return;
			closing = true;
			await workers.dispose();
			await Promise.allSettled([...applying.values()]);
			disposed = true; lifetime.abort();
		},
	};
}

export type StudyGenerationService = ReturnType<typeof createStudyGenerationService>;
