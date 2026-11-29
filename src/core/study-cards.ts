/** Links to the native Flashcards writer. No schedule or self-assessment is
 * copied into these records. Older links retain their original provenance. */
export type StudyCardImportStatus = "not_imported" | "importing" | "ready" | "partial" | "blocked" | "stale" | "deleted" | "empty";

export interface StudyCardProvenance {
	sheetVersion: number;
	checkpointId: string;
	sourceDigest: string;
	evidenceIds: string[];
}

export interface StudyCardLinkView {
	fingerprint: string;
	propositionId: string;
	cueId: string;
	available: boolean;
	current: boolean;
	modifiedInFlashcards: boolean;
	provenance: StudyCardProvenance[];
}

export type StudyCardImportErrorCode = "flashcards_unavailable" | "import_interrupted" | "native_deleted" | "source_changed";

export interface StudyCardImportView {
	sheetId: string;
	sheetVersion: number;
	sheetRevision: number;
	sourceDigest: string;
	status: StudyCardImportStatus;
	deckId: string | null;
	totalCards: number;
	importedCards: number;
	/** Previously imported cards outside the currently displayed version. */
	retainedCards: number;
	canReview: boolean;
	updatedAt: string | null;
	cards: StudyCardLinkView[];
	error?: { code: StudyCardImportErrorCode; message: string };
}

export interface StudyCardImportInput {
	sheetId: string;
	sheetVersion: number;
	expectedSheetRevision: number;
	requestId: string;
}

export type StudyCardImportDomainErrorCode = "invalid_input" | "not_found" | "conflict" | "storage_unavailable" | "limit_reached" | "not_ready";
export class StudyCardImportError extends Error {
	constructor(public readonly code: StudyCardImportDomainErrorCode, message: string) {
		super(message); this.name = "StudyCardImportError";
	}
}
