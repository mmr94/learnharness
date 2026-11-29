/** Framework-free contracts for practical sheets. These records describe
 * selected evidence and editorial artefacts; none is a mastery score. */
export const STUDY_SCHEMA_VERSION = 1 as const;
export const STUDY_GENERATOR_VERSION = "study-sheet-v1";
export const STUDY_CONTENT_LIMITS = {
	title: 500, objective: 8_000, essentialIdea: 16_000, method: 24_000,
	workedExample: 24_000, pitfall: 4_000, maxPitfalls: 12,
	recallQuestion: 8_000, transferExercise: 12_000,
} as const;

export interface StudyEvidence {
	id: string;
	kind: "explanation" | "native-question" | "plugin-question" | "practice";
	/** Persisted native message ID, never an ID from the UI projection. */
	messageId: string;
	contentIndex?: number;
	toolCallId?: string;
	toolName?: string;
	answerMessageId?: string;
	text: string;
	observedResult?: "correct" | "incorrect" | "ungraded";
}

export interface StudySourceSnapshot {
	schemaVersion: 1;
	chatId: string;
	nodeId: string;
	nodeTitle: string;
	nodeSummary?: string;
	edges: Array<{ from: string; to: string }>;
	/** SHA256 of canonical node/edges/evidence, excluding capturedAt. */
	sourceDigest: string;
	capturedAt: string;
	evidence: StudyEvidence[];
}

export interface StudyCheckpoint {
	id: string;
	revision: number;
	status: "proposed" | "confirmed";
	source: StudySourceSnapshot;
	proposedAt: string;
	confirmedAt?: string;
}

export interface StudySheetContent {
	title: string;
	objective: string;
	essentialIdea: string;
	method: string;
	workedExample: string;
	pitfalls: string[];
	recallQuestion: string;
	transferExercise: string;
}

export interface StudyCardDraft {
	question: string;
	answer: string;
	evidenceIds: string[];
}

/** Structured model output. Source identities are sealed by the host. */
export interface StudyGeneratedSheet extends StudySheetContent {
	cards: StudyCardDraft[];
}

export interface StudySheetVersion {
	sheetId: string;
	version: number;
	revision: number;
	checkpointId: string;
	sourceDigest: string;
	createdAt: string;
	origin: "generated" | "manual";
	generationId?: string;
	content: StudySheetContent;
	cardDrafts: StudyCardDraft[];
}

export interface StudySheet extends StudySheetVersion {
	/** Stable across newer checkpoints of the same native node. */
	id: string;
	chatId: string;
	nodeId: string;
	updatedAt: string;
	archivedAt?: string;
	source: StudySourceSnapshot;
}

export type StudyGenerationState = "blocked" | "queued" | "running" | "ready" | "failed" | "cancelled" | "interrupted";
export interface StudyGeneration {
	id: string;
	checkpointId: string;
	sourceDigest: string;
	sourceRevision: number;
	expectedSheetRevision: number | null;
	generatorVersion: string;
	attemptId: string;
	taskId?: string;
	state: StudyGenerationState;
	purpose: "manual" | "automatic";
	/** Only a deliberate regeneration may replace a pre-existing manual edit. */
	replaceEdited: boolean;
	/** A fresh, explicit manual regeneration, rather than automatic replay. */
	regenerate: boolean;
	createdAt: string;
	updatedAt: string;
	result?: StudyGeneratedSheet;
	appliedSheetId?: string;
	appliedSheetVersion?: number;
	error?: { code: string; message: string };
}

export interface StudyPreferences {
	revision: number;
	automaticGeneration: boolean;
}

export interface StudyPage<T> {
	items: T[];
	total: number;
	offset: number;
	limit: number;
}
export interface StudyListQuery {
	search?: string;
	chatId?: string;
	archived?: boolean;
	offset?: number;
	limit?: number;
}

export interface StudyGenerationAcceptance {
	checkpointId: string;
	sourceDigest: string;
	sourceRevision: number;
	expectedSheetRevision: number | null;
	generatorVersion?: string;
	attemptId: string;
	purpose: "manual" | "automatic";
	replaceEdited?: boolean;
	regenerate?: boolean;
	blockedReason?: { code: string; message: string };
}

export type StudyConflictReason = "source_changed" | "sheet_changed" | "manual_edit" | "archived";
export interface StudyGenerationCommit {
	generationId: string;
	result: StudyGeneratedSheet;
	/** Caller must resolve the native source again immediately before commit. */
	currentSourceDigest: string | null;
	taskId?: string;
}
export interface StudyGenerationCommitResult {
	generation: StudyGeneration;
	applied: boolean;
	sheet: StudySheet | null;
	conflict?: StudyConflictReason;
}

export interface StudyStore {
	getPreferences(): StudyPreferences;
	updatePreferences(input: { expectedRevision: number; automaticGeneration: boolean }): StudyPreferences;
	proposeCheckpoint(source: StudySourceSnapshot): StudyCheckpoint;
	confirmCheckpoint(input: { id: string; expectedRevision: number }): StudyCheckpoint;
	getCheckpoint(id: string): StudyCheckpoint | null;
	listCheckpoints(query?: StudyListQuery): StudyPage<StudyCheckpoint>;
	getSheet(id: string): StudySheet | null;
	findSheetForSource(chatId: string, nodeId: string): StudySheet | null;
	listSheets(query?: StudyListQuery): StudyPage<StudySheet>;
	getSheetHistory(id: string, query?: Pick<StudyListQuery, "offset" | "limit">): StudyPage<StudySheetVersion>;
	editSheet(input: { id: string; expectedRevision: number; content: StudySheetContent }): StudySheet;
	archiveSheet(input: { id: string; expectedRevision: number; archived: boolean }): StudySheet;
	acceptGeneration(input: StudyGenerationAcceptance): { generation: StudyGeneration; replayed: boolean };
	getGeneration(id: string): StudyGeneration | null;
	listGenerations(query?: Pick<StudyListQuery, "offset" | "limit">): StudyPage<StudyGeneration>;
	updateGeneration(input: { id: string; state: StudyGenerationState; taskId?: string; error?: { code: string; message: string } }): StudyGeneration;
	commitGeneratedSheet(input: StudyGenerationCommit): StudyGenerationCommitResult;
}

export type StudyErrorCode = "invalid_input" | "not_found" | "conflict" | "limit_reached" | "storage_unavailable" | "source_missing" | "source_stale";
export class StudyDomainError extends Error {
	constructor(public readonly code: StudyErrorCode, message: string, public readonly fields?: Record<string, string>) { super(message); this.name = "StudyDomainError"; }
}
