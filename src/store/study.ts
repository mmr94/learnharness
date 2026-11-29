/** Private, bounded practical-sheet ledger. Transactions are synchronous:
 * read/CAS/write cannot interleave in the one profile-owning Node process.
 * Like native chats, a profile must not be shared by multiple writers. */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PATHS } from "../../config.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import {
	STUDY_GENERATOR_VERSION, STUDY_SCHEMA_VERSION, STUDY_CONTENT_LIMITS, StudyDomainError,
	type StudyStore, type StudyCheckpoint, type StudyGeneration, type StudyGenerationAcceptance,
	type StudyGeneratedSheet, type StudyGenerationCommitResult, type StudySheet,
	type StudySheetContent, type StudySheetVersion, type StudySourceSnapshot,
	type StudyPage, type StudyListQuery, type StudyPreferences, type StudyConflictReason,
} from "../core/study.ts";

export const STUDY_MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_CHECKPOINTS = 2_000, MAX_SHEETS = 1_000, MAX_GENERATIONS = 4_000, MAX_VERSIONS = 64;
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,180}$/);
const sourceIdSchema = z.string().min(1).max(240).refine(value => !/[\x00-\x1f\x7f]/.test(value));
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const dateSchema = z.string().datetime({ offset: true }).refine(value => {
	const year = new Date(value).getUTCFullYear(); return year >= 1970 && year <= 2100;
});
const revisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const errorSchema = z.strictObject({ code: z.string().regex(/^[a-z0-9_-]{1,80}$/), message: z.string().max(500) });
const evidenceSchema = z.strictObject({
	id: idSchema, kind: z.enum(["explanation", "native-question", "plugin-question", "practice"]),
	messageId: sourceIdSchema, contentIndex: z.number().int().min(0).max(100_000).optional(),
	toolCallId: sourceIdSchema.optional(), toolName: z.string().min(1).max(200).optional(),
	answerMessageId: sourceIdSchema.optional(), text: z.string().min(1).max(64 * 1024),
	observedResult: z.enum(["correct", "incorrect", "ungraded"]).optional(),
});
const sourceSchema = z.strictObject({
	schemaVersion: z.literal(1), chatId: idSchema, nodeId: sourceIdSchema, nodeTitle: z.string().min(1).max(1_000),
	nodeSummary: z.string().max(8_000).optional(), edges: z.array(z.strictObject({ from: sourceIdSchema, to: sourceIdSchema })).max(1_000),
	sourceDigest: digestSchema, capturedAt: dateSchema, evidence: z.array(evidenceSchema).min(1).max(96),
}).superRefine((value, context) => {
	if (new Set(value.evidence.map(item => item.id)).size !== value.evidence.length) context.addIssue({ code: "custom", message: "Evidence IDs must be unique." });
	if (Buffer.byteLength(JSON.stringify(value), "utf8") > 256 * 1024) context.addIssue({ code: "custom", message: "Selected sources are too large." });
});
const nonempty = (limit: number) => z.string().min(1).max(limit).refine(value => value.trim().length > 0);
const contentSchema = z.strictObject({
	title: nonempty(STUDY_CONTENT_LIMITS.title), objective: nonempty(STUDY_CONTENT_LIMITS.objective), essentialIdea: nonempty(STUDY_CONTENT_LIMITS.essentialIdea),
	method: nonempty(STUDY_CONTENT_LIMITS.method), workedExample: nonempty(STUDY_CONTENT_LIMITS.workedExample),
	pitfalls: z.array(nonempty(STUDY_CONTENT_LIMITS.pitfall)).max(STUDY_CONTENT_LIMITS.maxPitfalls), recallQuestion: nonempty(STUDY_CONTENT_LIMITS.recallQuestion),
	transferExercise: nonempty(STUDY_CONTENT_LIMITS.transferExercise),
});
const cardSchema = z.strictObject({ question: z.string().min(1).max(4_000), answer: z.string().min(1).max(8_000), evidenceIds: z.array(idSchema).min(1).max(24) });
const generatedSchema = contentSchema.extend({ cards: z.array(cardSchema).max(24) });
const checkpointSchema = z.strictObject({
	id: idSchema, revision: revisionSchema, status: z.enum(["proposed", "confirmed"]), source: sourceSchema,
	proposedAt: dateSchema, confirmedAt: dateSchema.optional(),
});
const versionSchema = z.strictObject({
	sheetId: idSchema, version: revisionSchema, revision: revisionSchema, checkpointId: idSchema,
	sourceDigest: digestSchema, createdAt: dateSchema, origin: z.enum(["generated", "manual"]), generationId: idSchema.optional(),
	content: contentSchema, cardDrafts: z.array(cardSchema).max(24),
});
const sheetSchema = z.strictObject({
	id: idSchema, chatId: idSchema, nodeId: sourceIdSchema, revision: revisionSchema,
	createdAt: dateSchema, updatedAt: dateSchema, archivedAt: dateSchema.optional(), versions: z.array(versionSchema).min(1).max(MAX_VERSIONS),
});
const generationSchema = z.strictObject({
	id: idSchema, checkpointId: idSchema, sourceDigest: digestSchema, sourceRevision: revisionSchema,
	expectedSheetRevision: revisionSchema.nullable(), generatorVersion: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
	attemptId: idSchema, taskId: sourceIdSchema.optional(), state: z.enum(["blocked", "queued", "running", "ready", "failed", "cancelled", "interrupted"]),
	purpose: z.enum(["manual", "automatic"]), replaceEdited: z.boolean(), regenerate: z.boolean(),
	createdAt: dateSchema, updatedAt: dateSchema, result: generatedSchema.optional(), appliedSheetId: idSchema.optional(),
	appliedSheetVersion: revisionSchema.optional(), error: errorSchema.optional(),
});
const preferencesSchema = z.strictObject({ revision: revisionSchema, automaticGeneration: z.boolean() });
const stateSchema = z.strictObject({
	schemaVersion: z.literal(STUDY_SCHEMA_VERSION), revision: revisionSchema, preferences: preferencesSchema,
	checkpoints: z.array(checkpointSchema).max(MAX_CHECKPOINTS), sheets: z.array(sheetSchema).max(MAX_SHEETS), generations: z.array(generationSchema).max(MAX_GENERATIONS),
});
type StoredState = z.infer<typeof stateSchema>;
type StoredSheet = StoredState["sheets"][number];

function validated<T>(schema: z.ZodType, input: unknown): T {
	const result = schema.safeParse(input);
	if (!result.success) {
		const fields: Record<string, string> = Object.create(null);
		for (const issue of result.error.issues) { const key = issue.path.map(String).join("."); if (key && !Object.hasOwn(fields, key)) fields[key] = "Invalid value"; }
		throw new StudyDomainError("invalid_input", "The study record contains invalid or oversized data.", fields);
	}
	return result.data as T;
}
export function validateStudySource(input: unknown): StudySourceSnapshot { return validated(sourceSchema, input); }
export function validateStudySheetContent(input: unknown): StudySheetContent { return validated(contentSchema, input); }
export function validateStudyGeneratedSheet(input: unknown, source?: StudySourceSnapshot): StudyGeneratedSheet {
	const value = validated<StudyGeneratedSheet>(generatedSchema, input);
	if (source) {
		const ids = new Set(source.evidence.map(item => item.id));
		if (value.cards.some(card => card.evidenceIds.some(id => !ids.has(id)))) throw new StudyDomainError("invalid_input", "A card refers to evidence outside the accepted source snapshot.");
	}
	return value;
}
const copy = <T>(value: T): T => structuredClone(value);
const invalid = (message: string): never => { throw new StudyDomainError("invalid_input", message); };
const conflict = (): never => { throw new StudyDomainError("conflict", "This record changed. Reload it before saving."); };
const required = <T>(value: T | undefined, label: string): T => { if (value === undefined) throw new StudyDomainError("not_found", `${label} was not found.`); return value; };
const boundedId = (value: unknown) => validated<string>(idSchema, value);
const boundedRevision = (value: unknown) => validated<number>(revisionSchema, value);

function page<T>(items: T[], query: Pick<StudyListQuery, "offset" | "limit"> = {}): StudyPage<T> {
	const offset = query.offset ?? 0, limit = query.limit ?? 20;
	if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) invalid("Invalid study page range.");
	return { items: copy(items.slice(offset, offset + limit)), total: items.length, offset, limit };
}
function normalizedQuery(query: StudyListQuery = {}) {
	if (query.chatId !== undefined) boundedId(query.chatId);
	if (query.search !== undefined && (typeof query.search !== "string" || query.search.length > 300)) invalid("Invalid study search.");
	if (query.archived !== undefined && typeof query.archived !== "boolean") invalid("Invalid archive filter.");
	return { ...query, search: query.search?.trim().toLocaleLowerCase() };
}
function initialState(): StoredState {
	return { schemaVersion: 1, revision: 1, preferences: { revision: 1, automaticGeneration: false }, checkpoints: [], sheets: [], generations: [] };
}

export interface StudyStoreOptions { directory?: string; now?: () => Date; id?: (prefix: string) => string }
export function createStudyStore(options: StudyStoreOptions = {}): StudyStore {
	const directory = path.resolve(/* turbopackIgnore: true */ options.directory ?? path.join(/* turbopackIgnore: true */ PATHS.data, "study"));
	const file = path.join(/* turbopackIgnore: true */ directory, "state.json");
	const now = () => validated<string>(dateSchema, (options.now?.() ?? new Date()).toISOString());
	const mint = (prefix: string) => boundedId(options.id?.(prefix) ?? `${prefix}_${randomUUID().replaceAll("-", "")}`);
	const ensureDirectory = () => {
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		const stat = fs.lstatSync(directory);
		if (!stat.isDirectory() || stat.isSymbolicLink()) throw new StudyDomainError("storage_unavailable", "Study storage is not a private directory.");
		fs.chmodSync(directory, 0o700);
	};
	const read = (): StoredState => {
		let descriptor: number | undefined;
		try {
			const directoryStat = fs.lstatSync(directory);
			if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || fs.lstatSync(file).isSymbolicLink()) throw new Error("Invalid study ledger path.");
			descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
			const stat = fs.fstatSync(descriptor);
			if (!stat.isFile() || stat.size > STUDY_MAX_FILE_BYTES || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw new Error("Invalid study ledger size or permissions.");
			const state = validated<StoredState>(stateSchema, JSON.parse(fs.readFileSync(descriptor, "utf8")));
			assertLinks(state);
			return state;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return initialState();
			throw new StudyDomainError("storage_unavailable", "The study ledger could not be read safely. Its existing contents were preserved.");
		} finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
	};
	const transact = <T>(update: (state: StoredState) => T): T => {
		try {
			ensureDirectory();
			const state = read(), result = update(state);
			state.revision++;
			const normalized = validated<StoredState>(stateSchema, state);
			assertLinks(normalized);
			const text = JSON.stringify(normalized, null, "\t");
			if (Buffer.byteLength(text) > STUDY_MAX_FILE_BYTES) throw new StudyDomainError("limit_reached", "The study ledger is full. Existing records were preserved.");
			writeFileAtomicSync(file, text, { mode: 0o600 });
			return copy(result);
		} catch (error) {
			if (error instanceof StudyDomainError) throw error;
			throw new StudyDomainError("storage_unavailable", "The study record could not be saved. Existing records were preserved.");
		}
	};
	const sheetView = (state: StoredState, sheet: StoredSheet): StudySheet => {
		const latest = required(sheet.versions.at(-1), "Sheet version");
		const checkpoint = required(state.checkpoints.find(item => item.id === latest.checkpointId), "Checkpoint");
		return { ...copy(latest), id: sheet.id, chatId: sheet.chatId, nodeId: sheet.nodeId, revision: sheet.revision,
			updatedAt: sheet.updatedAt, ...(sheet.archivedAt ? { archivedAt: sheet.archivedAt } : {}), source: copy(checkpoint.source) };
	};
	const findSheet = (state: StoredState, checkpoint: StudyCheckpoint) => state.sheets.find(item => item.chatId === checkpoint.source.chatId && item.nodeId === checkpoint.source.nodeId);
	const api: StudyStore = {
		getPreferences() { return copy(read().preferences); },
		updatePreferences(input) { return transact(state => {
			boundedRevision(input.expectedRevision);
			if (typeof input.automaticGeneration !== "boolean") invalid("Invalid automatic generation preference.");
			if (input.expectedRevision !== state.preferences.revision) conflict();
			return state.preferences = { revision: state.preferences.revision + 1, automaticGeneration: input.automaticGeneration };
		}); },
		proposeCheckpoint(rawSource) { const source = validateStudySource(rawSource); return transact(state => {
			const existing = state.checkpoints.find(item => item.source.chatId === source.chatId && item.source.nodeId === source.nodeId && item.source.sourceDigest === source.sourceDigest);
			if (existing) return existing;
			if (state.checkpoints.length >= MAX_CHECKPOINTS) throw new StudyDomainError("limit_reached", "The checkpoint limit was reached.");
			const checkpoint: StudyCheckpoint = { id: mint("checkpoint"), revision: 1, status: "proposed", source, proposedAt: now() };
			state.checkpoints.push(checkpoint); return checkpoint;
		}); },
		confirmCheckpoint(input) { return transact(state => {
			const checkpoint = required(state.checkpoints.find(item => item.id === boundedId(input.id)), "Checkpoint");
			if (checkpoint.revision !== boundedRevision(input.expectedRevision)) conflict();
			if (checkpoint.status === "confirmed") return checkpoint;
			checkpoint.status = "confirmed"; checkpoint.confirmedAt = now(); checkpoint.revision++; return checkpoint;
		}); },
		getCheckpoint(id) { boundedId(id); return copy(read().checkpoints.find(item => item.id === id) ?? null); },
		listCheckpoints(rawQuery) {
			const query = normalizedQuery(rawQuery), items = read().checkpoints.filter(item => (!query.chatId || item.source.chatId === query.chatId) && (!query.search || item.source.nodeTitle.toLocaleLowerCase().includes(query.search)));
			return page(items.sort((a, b) => b.proposedAt.localeCompare(a.proposedAt) || a.id.localeCompare(b.id)), query);
		},
		getSheet(id) { boundedId(id); const state = read(), sheet = state.sheets.find(item => item.id === id); return sheet ? sheetView(state, sheet) : null; },
		findSheetForSource(chatId, nodeId) { boundedId(chatId); validated(sourceIdSchema, nodeId); const state = read(), sheet = state.sheets.find(item => item.chatId === chatId && item.nodeId === nodeId); return sheet ? sheetView(state, sheet) : null; },
		listSheets(rawQuery) {
			const query = normalizedQuery(rawQuery), state = read();
			const items = state.sheets.filter(item => query.archived === undefined ? !item.archivedAt : Boolean(item.archivedAt) === query.archived)
				.filter(item => !query.chatId || item.chatId === query.chatId).map(item => sheetView(state, item))
				.filter(item => !query.search || `${item.content.title}\n${item.source.nodeTitle}`.toLocaleLowerCase().includes(query.search));
			return page(items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)), query);
		},
		getSheetHistory(id, query) { boundedId(id); const sheet = required(read().sheets.find(item => item.id === id), "Sheet"); return page([...sheet.versions].reverse(), query); },
		editSheet(input) { const content = validateStudySheetContent(input.content); return transact(state => {
			const sheet = required(state.sheets.find(item => item.id === boundedId(input.id)), "Sheet");
			if (sheet.revision !== boundedRevision(input.expectedRevision)) conflict();
			if (sheet.archivedAt) throw new StudyDomainError("conflict", "Restore this sheet before editing it.");
			const previous = required(sheet.versions.at(-1), "Sheet version");
			if (sheet.versions.length >= MAX_VERSIONS) throw new StudyDomainError("limit_reached", "The sheet version limit was reached.");
			sheet.revision++; sheet.updatedAt = now();
			sheet.versions.push({ sheetId: sheet.id, version: previous.version + 1, revision: sheet.revision, checkpointId: previous.checkpointId,
				sourceDigest: previous.sourceDigest, createdAt: sheet.updatedAt, origin: "manual", content, cardDrafts: copy(previous.cardDrafts) });
			return sheetView(state, sheet);
		}); },
		archiveSheet(input) { return transact(state => {
			const sheet = required(state.sheets.find(item => item.id === boundedId(input.id)), "Sheet");
			if (typeof input.archived !== "boolean") invalid("Invalid archive state.");
			if (sheet.revision !== boundedRevision(input.expectedRevision)) conflict();
			if (Boolean(sheet.archivedAt) !== input.archived) {
				sheet.revision++; sheet.updatedAt = now();
				if (input.archived) sheet.archivedAt = sheet.updatedAt; else delete sheet.archivedAt;
			}
			return sheetView(state, sheet);
		}); },
		acceptGeneration(input) { return transact(state => {
			validateAcceptance(input);
			const oldAttempt = state.generations.find(item => item.attemptId === input.attemptId);
			if (oldAttempt) {
				if (!sameAcceptance(oldAttempt, input)) conflict();
				return { generation: oldAttempt, replayed: true };
			}
			const checkpoint = required(state.checkpoints.find(item => item.id === input.checkpointId), "Checkpoint");
			if (checkpoint.status !== "confirmed" || checkpoint.revision !== input.sourceRevision || checkpoint.source.sourceDigest !== input.sourceDigest) conflict();
			const generatorVersion = input.generatorVersion ?? STUDY_GENERATOR_VERSION;
			const matching = [...state.generations].reverse().find(item => item.checkpointId === checkpoint.id && item.sourceDigest === input.sourceDigest && item.generatorVersion === generatorVersion &&
				(item.state === "queued" || item.state === "running" || (!input.regenerate && item.state === "ready" && !!item.appliedSheetId)));
			if (matching) return { generation: matching, replayed: true };
			const sheet = findSheet(state, checkpoint);
			if ((sheet?.revision ?? null) !== input.expectedSheetRevision) conflict();
			if (state.generations.length >= MAX_GENERATIONS) throw new StudyDomainError("limit_reached", "The generation history limit was reached.");
			const reason = sheet?.archivedAt ? { code: "archived", message: "Restore this sheet before generating a new version." }
				: sheet?.versions.at(-1)?.origin === "manual" && !input.replaceEdited ? { code: "manual_edit", message: "An existing manual edit requires an explicit regeneration." } : input.blockedReason;
			const timestamp = now();
			const generation: StudyGeneration = { id: mint("generation"), checkpointId: checkpoint.id, sourceDigest: input.sourceDigest,
				sourceRevision: input.sourceRevision, expectedSheetRevision: input.expectedSheetRevision, generatorVersion,
				attemptId: input.attemptId, purpose: input.purpose, replaceEdited: input.replaceEdited ?? false, regenerate: input.regenerate ?? false,
				state: reason ? "blocked" : "queued", createdAt: timestamp, updatedAt: timestamp, ...(reason ? { error: reason } : {}) };
			state.generations.push(generation); return { generation, replayed: false };
		}); },
		getGeneration(id) { boundedId(id); return copy(read().generations.find(item => item.id === id) ?? null); },
		listGenerations(query) { return page(read().generations.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)), query); },
		updateGeneration(input) { return transact(state => {
			const generation = required(state.generations.find(item => item.id === boundedId(input.id)), "Generation");
			const states = generationSchema.shape.state.options;
			if (!states.includes(input.state)) invalid("Invalid generation state.");
			if (generation.appliedSheetId || generation.state === "cancelled" || generation.state === "failed" || generation.state === "interrupted") {
				if (input.state !== generation.state) conflict();
			}
			if (generation.state === "ready" && input.state !== "ready") conflict();
			if (input.state === "ready" && !generation.result) invalid("Commit the structured result before marking a generation ready.");
			if (generation.state === "blocked" && input.state !== "blocked" && input.state !== "cancelled") conflict();
			if (input.state === "queued" && generation.state !== "queued") conflict();
			if (input.taskId !== undefined) {
				validated(sourceIdSchema, input.taskId);
				if (generation.taskId && generation.taskId !== input.taskId) conflict();
				generation.taskId = input.taskId;
			}
			generation.state = input.state; generation.updatedAt = now();
			if (input.error) generation.error = validated(errorSchema, input.error); else if (input.state === "running") delete generation.error;
			return generation;
		}); },
		commitGeneratedSheet(input): StudyGenerationCommitResult { return transact(state => {
			const generation = required(state.generations.find(item => item.id === boundedId(input.generationId)), "Generation");
			const checkpoint = required(state.checkpoints.find(item => item.id === generation.checkpointId), "Checkpoint");
			const result = validateStudyGeneratedSheet(input.result, checkpoint.source);
			if (input.taskId !== undefined && generation.taskId && generation.taskId !== input.taskId) conflict();
			if (generation.appliedSheetId) {
				if (JSON.stringify(result) !== JSON.stringify(generation.result)) conflict();
				const sheet = required(state.sheets.find(item => item.id === generation.appliedSheetId), "Sheet");
				return { generation, applied: true, sheet: sheetView(state, sheet) };
			}
			if (generation.state !== "queued" && generation.state !== "running" && generation.state !== "ready") conflict();
			if (input.currentSourceDigest !== null) validated(digestSchema, input.currentSourceDigest);
			if (input.taskId !== undefined) {
				validated(sourceIdSchema, input.taskId);
				if (generation.taskId && generation.taskId !== input.taskId) conflict();
				generation.taskId = input.taskId;
			}
			generation.state = "ready"; generation.result = result; generation.updatedAt = now();
			let sheet = findSheet(state, checkpoint);
			const reason: StudyConflictReason | undefined = checkpoint.status !== "confirmed" || checkpoint.revision !== generation.sourceRevision || checkpoint.source.sourceDigest !== generation.sourceDigest || input.currentSourceDigest !== generation.sourceDigest ? "source_changed"
				: (sheet?.revision ?? null) !== generation.expectedSheetRevision ? "sheet_changed"
				: sheet?.archivedAt ? "archived" : sheet?.versions.at(-1)?.origin === "manual" && !generation.replaceEdited ? "manual_edit" : undefined;
			if (reason) {
				generation.error = { code: reason, message: "The generated result was preserved, but the current source or sheet changed. Review it before regenerating." };
				return { generation, applied: false, sheet: sheet ? sheetView(state, sheet) : null, conflict: reason };
			}
			if (!sheet) {
				if (state.sheets.length >= MAX_SHEETS) throw new StudyDomainError("limit_reached", "The practical sheet limit was reached.");
				sheet = { id: mint("sheet"), chatId: checkpoint.source.chatId, nodeId: checkpoint.source.nodeId, revision: 0, createdAt: now(), updatedAt: now(), versions: [] };
				state.sheets.push(sheet);
			}
			if (sheet.versions.length >= MAX_VERSIONS) throw new StudyDomainError("limit_reached", "The sheet version limit was reached.");
			sheet.revision++; sheet.updatedAt = now();
			const { cards, ...content } = result;
			const version: StudySheetVersion = { sheetId: sheet.id, version: (sheet.versions.at(-1)?.version ?? 0) + 1, revision: sheet.revision,
				checkpointId: checkpoint.id, sourceDigest: generation.sourceDigest, createdAt: sheet.updatedAt, origin: "generated",
				generationId: generation.id, content, cardDrafts: cards };
			sheet.versions.push(version); generation.appliedSheetId = sheet.id; generation.appliedSheetVersion = version.version; delete generation.error;
			return { generation, applied: true, sheet: sheetView(state, sheet) };
		}); },
	};
	return api;
}

function validateAcceptance(input: StudyGenerationAcceptance) {
	boundedId(input.checkpointId); boundedId(input.attemptId); boundedRevision(input.sourceRevision);
	validated(digestSchema, input.sourceDigest);
	if (input.expectedSheetRevision !== null) boundedRevision(input.expectedSheetRevision);
	if (input.generatorVersion !== undefined) validated(generationSchema.shape.generatorVersion, input.generatorVersion);
	if (input.purpose !== "manual" && input.purpose !== "automatic") invalid("Invalid generation purpose.");
	if (input.replaceEdited !== undefined && typeof input.replaceEdited !== "boolean" || input.regenerate !== undefined && typeof input.regenerate !== "boolean") invalid("Invalid regeneration preference.");
	if (input.purpose === "automatic" && (input.replaceEdited || input.regenerate)) invalid("Automatic work cannot request replacement of an edited sheet.");
	if (input.blockedReason !== undefined) validated(errorSchema, input.blockedReason);
}
function sameAcceptance(generation: StudyGeneration, input: StudyGenerationAcceptance) {
	return generation.checkpointId === input.checkpointId && generation.sourceDigest === input.sourceDigest && generation.sourceRevision === input.sourceRevision &&
		generation.expectedSheetRevision === input.expectedSheetRevision && generation.generatorVersion === (input.generatorVersion ?? STUDY_GENERATOR_VERSION) &&
		generation.purpose === input.purpose && generation.replaceEdited === (input.replaceEdited ?? false) && generation.regenerate === (input.regenerate ?? false);
}
function assertLinks(state: StoredState) {
	for (const collection of [state.checkpoints, state.sheets, state.generations]) if (new Set(collection.map(item => item.id)).size !== collection.length) throw new Error("Duplicate study identity.");
	const checkpointKeys = new Set<string>();
	for (const item of state.checkpoints) {
		const key = JSON.stringify([item.source.chatId, item.source.nodeId, item.source.sourceDigest]);
		if (checkpointKeys.has(key) || (item.status === "confirmed") !== !!item.confirmedAt) throw new Error("Invalid checkpoint history.");
		checkpointKeys.add(key);
	}
	const checkpoints = new Map(state.checkpoints.map(item => [item.id, item]));
	const sheetKeys = new Set<string>();
	for (const sheet of state.sheets) {
		const key = JSON.stringify([sheet.chatId, sheet.nodeId]);
		if (sheetKeys.has(key)) throw new Error("Duplicate sheet source.");
		sheetKeys.add(key);
		let version = 0, revision = 0;
		for (const item of sheet.versions) {
			const checkpoint = checkpoints.get(item.checkpointId);
			if (!checkpoint || checkpoint.source.chatId !== sheet.chatId || checkpoint.source.nodeId !== sheet.nodeId || checkpoint.source.sourceDigest !== item.sourceDigest || item.sheetId !== sheet.id || item.version !== ++version || item.revision <= revision || item.revision > sheet.revision) throw new Error("Invalid sheet history.");
			revision = item.revision;
			validateStudyGeneratedSheet({ ...item.content, cards: item.cardDrafts }, checkpoint.source);
		}
	}
	for (const item of state.generations) {
		const checkpoint = checkpoints.get(item.checkpointId);
		if (!checkpoint || item.sourceDigest !== checkpoint.source.sourceDigest || checkpoint.status !== "confirmed" || item.sourceRevision > checkpoint.revision || item.purpose === "automatic" && (item.replaceEdited || item.regenerate)) throw new Error("Missing generation checkpoint.");
		if (item.state === "ready" && !item.result || item.appliedSheetId && item.state !== "ready" || Boolean(item.appliedSheetId) !== Boolean(item.appliedSheetVersion)) throw new Error("Invalid generation result state.");
		if (item.result) validateStudyGeneratedSheet(item.result, checkpoint.source);
		if (item.appliedSheetId && !state.sheets.some(sheet => sheet.id === item.appliedSheetId && sheet.versions.some(version => version.generationId === item.id && version.version === item.appliedSheetVersion))) throw new Error("Missing applied generation result.");
	}
}
