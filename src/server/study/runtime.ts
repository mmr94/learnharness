/** One set of study writers per profile-owning process. Factories stay explicit
 * for isolated fixtures; HTTP never accepts a profile or filesystem location. */
import path from "node:path";
import { AUTH_FILE, PATHS } from "../../../config.ts";
import { emit, subscribe, type StudyChangeArea } from "../../core/events.ts";
import { StudyDomainError, type StudyCheckpoint, type StudySheet, type StudySheetDetail, type StudySourceList } from "../../core/index.ts";
import type { StartShortReviewInput } from "../../core/study-review.ts";
import { chatStore } from "../../store/chats.ts";
import { createStudyStore, validateStudySheetContent } from "../../store/study.ts";
import { createStudyReminderAuthorityReader, createStudyReminderService } from "../study-reminders/index.ts";
import { createStudyCardImportService } from "./card-import.ts";
import { createStudyCheckpointCoordinator } from "./checkpoints.ts";
import { createStudyCheckpointConfirmation } from "./confirmation.ts";
import { createFlashcardsAdapter } from "./flashcards.ts";
import { microPreferences } from "./micro-preferences.ts";
import { listConcepts } from "./notions.ts";
import type { submitCoachAnswer } from "./coach-runtime.ts";
import { createStudyGenerationService } from "./generation.ts";
import { createShortReviewService } from "./review.ts";
import { buildStudySourceSnapshot, captureStudySource, inspectStudySource, listStudySourceNodes } from "./sources.ts";
import { createVariantPreparation } from "./variant-models.ts";

export function createStudyRuntime() {
	const directory = path.join(/* turbopackIgnore: true */ PATHS.data, "study");
	const store = createStudyStore({ directory });
	const flashcards = createFlashcardsAdapter();
	const changed = (chatId?: string, area?: StudyChangeArea) => emit("study-changed", { ...(chatId ? { chatId } : {}), ...(area ? { area } : {}) });
	const captureSource = (chatId: string, nodeId: string, evidenceIds?: string[]) => captureStudySource({ chatId, nodeId, evidenceIds });
	const generations = createStudyGenerationService({
		directory: path.join(/* turbopackIgnore: true */ directory, "generation"), store,
		resolveSource: captureSource,
		onChange(generation) { changed(store.getCheckpoint(generation.checkpointId)?.source.chatId, generation.appliedSheetId ? "sheets" : "generations"); },
	});
	const cards = createStudyCardImportService({ directory: path.join(/* turbopackIgnore: true */ directory, "card-links"), study: store, flashcards });
	const reviews = createShortReviewService({
		directory: path.join(/* turbopackIgnore: true */ directory, "reviews"), flashcards,
		prepareQuizzes: createVariantPreparation({
			directory, flashcards, enabled: microPreferences.enabled, onDisabled: microPreferences.onDisabled,
		}),
	});
	const reminders = createStudyReminderService({
		directory: path.dirname(/* turbopackIgnore: true */ AUTH_FILE),
		getAccountAuthority: createStudyReminderAuthorityReader(),
		readiness: includeConcept => flashcards.readiness({}, includeConcept),
		coachReminder: async () => (await import("./coach-runtime.ts")).getCoachReminder(),
	});
	const checkpoints = createStudyCheckpointCoordinator({
		directory: path.join(/* turbopackIgnore: true */ directory, "checkpoints"), chatStore, studyStore: store,
		captureSource: (record, nodeId) => buildStudySourceSnapshot(record, nodeId),
		onProposed(checkpoint) { changed(checkpoint.source.chatId, "checkpoints"); },
	});
	const confirmCheckpoint = createStudyCheckpointConfirmation({ store, inspectSource: inspectStudySource,
		startGeneration: input => generations.start(input), onConfirmed: chatId => changed(chatId, "checkpoints") });
	let started = false;
	let unsubscribe: (() => void) | undefined;
	const runtime = {
		async getCoachPlan() { return (await import("./coach-runtime.ts")).getCoachPlan(); },
		async submitCoachAnswer(input: Parameters<typeof submitCoachAnswer>[0]) {
			return (await import("./coach-runtime.ts")).submitCoachAnswer(input);
		},
		listConcepts,
		microPreferences,
		store, cards, reviews, reminders, generations, changed, validateSheetContent: validateStudySheetContent,
		captureSource,
		listSources(chatId: string): StudySourceList {
			const source = listStudySourceNodes(chatId);
			const pageSize = 50; // The private study store's maximum page size.
			const checkpoints = new Map<string, StudyCheckpoint>();
			for (let offset = 0; ;) {
				const page = store.listCheckpoints({ chatId, offset, limit: pageSize });
				for (const checkpoint of page.items) if (!checkpoints.has(checkpoint.source.nodeId)) checkpoints.set(checkpoint.source.nodeId, checkpoint);
				if (!page.items.length || offset + page.items.length >= page.total) break;
				offset += page.items.length;
			}
			const sheets = new Map<string, StudySheet>();
			for (const archived of [false, true]) for (let offset = 0; ;) {
				const page = store.listSheets({ chatId, archived, offset, limit: pageSize });
				for (const sheet of page.items) sheets.set(sheet.nodeId, sheet);
				if (!page.items.length || offset + page.items.length >= page.total) break;
				offset += page.items.length;
			}
			return { ...source, nodes: source.nodes.map(node => ({ ...node,
				checkpoint: checkpoints.get(node.nodeId) ?? null,
				sheet: sheets.get(node.nodeId) ?? null,
			})) };
		},
		getSheetDetail(id: string): StudySheetDetail {
			const sheet = store.getSheet(id);
			if (!sheet) throw new StudyDomainError("not_found", "This practical sheet is no longer available.");
			return { ...sheet, sourceStatus: inspectStudySource(sheet.source).status };
		},
		confirmCheckpoint,
		async readiness(sheetId?: string) { return flashcards.readiness(sheetId ? await cards.reviewScope(sheetId) : undefined); },
		async startReview(input: StartShortReviewInput) {
			const resolved = input.sheetId ? { ...input, scope: await cards.reviewScope(input.sheetId) } : input;
			return reviews.start(resolved);
		},
		async start() {
			if (started) return;
			started = true;
			try {
				await generations.reconcile();
				await checkpoints.reconcile();
				checkpoints.start();
				unsubscribe = subscribe(event => {
					if (event.type === "plugins-changed" || event.type === "plugin-message" && event.pluginId === "flashcards") changed(undefined, "reviews");
				});
				reminders.start();
			} catch (error) { started = false; unsubscribe?.(); unsubscribe = undefined; checkpoints.stop(); reminders.stop(); await generations.dispose(); throw error; }
		},
		async dispose() { unsubscribe?.(); unsubscribe = undefined; checkpoints.stop(); reminders.stop(); await checkpoints.drain(); await generations.dispose(); started = false; },
	};
	return runtime;
}
export type StudyRuntime = ReturnType<typeof createStudyRuntime>;

interface StudyRuntimeGlobal { __lhStudyRuntime?: { key: string; promise: Promise<StudyRuntime> } }
export function getStudyRuntime(): Promise<StudyRuntime> {
	const global = globalThis as typeof globalThis & StudyRuntimeGlobal;
	const key = `${PATHS.data}\0${AUTH_FILE}`;
	if (global.__lhStudyRuntime?.key === key) return global.__lhStudyRuntime.promise;
	const promise = Promise.resolve().then(async () => {
		const runtime = createStudyRuntime(); await runtime.start(); return runtime;
	}).catch(error => {
		if (global.__lhStudyRuntime?.promise === promise) delete global.__lhStudyRuntime;
		throw error;
	});
	global.__lhStudyRuntime = { key, promise };
	return promise;
}

/** Next's build workers must not recover jobs, write keys or start a scheduler. */
export async function initializeStudyRuntime(): Promise<void> {
	if (process.env.NEXT_PHASE === "phase-production-build") return;
	await getStudyRuntime();
}
