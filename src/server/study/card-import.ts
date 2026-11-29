/** Durable intents bridge applied practical sheets to the native Flashcards
 * writer. A receipt may be replayed after an uncertain response; schedules,
 * history, card edits and deletions remain owned by Flashcards. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { StudyCardDraft, StudySheet, StudyStore } from "../../core/study.ts";
import {
	StudyCardImportError, type StudyCardImportInput, type StudyCardImportView,
	type StudyCardImportStatus, type StudyCardImportErrorCode, type StudyCardProvenance,
} from "../../core/study-cards.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import type { FlashcardsAdapter, FlashcardsReviewScope, FlashcardsState } from "./flashcards.ts";

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_CARDS = 512, MAX_ATTEMPTS = 1024;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,180}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const date = z.string().datetime({ offset: true });
const requestId = z.string().min(1).max(240).refine(value => !/[\x00-\x1f\x7f]/.test(value));
const nativeId = z.string().min(1).max(240).refine(value => !/[\x00-\x1f\x7f]/.test(value));
const provenanceSchema = z.strictObject({
	sheetVersion: revision, checkpointId: id, sourceDigest: digest,
	evidenceIds: z.array(id).min(1).max(96),
});
const cardSchema = z.strictObject({
	fingerprint: digest, requestId, name: z.string().min(1).max(500),
	question: z.string().min(1).max(4000), answer: z.string().min(1).max(8000),
	propositionId: nativeId.optional(), cueId: nativeId.optional(),
	provenance: z.array(provenanceSchema).min(1).max(64),
});
const attemptSchema = z.strictObject({
	requestId, signature: digest, sheetVersion: revision, sheetRevision: revision,
	sourceDigest: digest, status: z.enum(["importing", "ready", "partial", "blocked", "stale", "deleted", "empty"]),
	createdAt: date, updatedAt: date,
	errorCode: z.enum(["flashcards_unavailable", "import_interrupted", "native_deleted", "source_changed"]).optional(),
});
const ledgerSchema = z.strictObject({
	schemaVersion: z.literal(1), sheetId: id, updatedAt: date,
	deck: z.strictObject({ requestId, name: z.string().min(1).max(500), deckId: nativeId.optional() }),
	cards: z.array(cardSchema).max(MAX_CARDS), attempts: z.array(attemptSchema).max(MAX_ATTEMPTS),
});
type Ledger = z.infer<typeof ledgerSchema>;
type CardIntent = Ledger["cards"][number];
type Attempt = Ledger["attempts"][number];
type CardsPort = Pick<FlashcardsAdapter, "getState" | "createDeck" | "createCard">;

export interface StudyCardImportDependencies {
	directory: string;
	study: Pick<StudyStore, "getSheet" | "getCheckpoint">;
	flashcards: CardsPort;
	now?: () => Date;
	operationTimeoutMs?: number;
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Trim ordinary prose only. Markdown's indented/fenced code may make even
// leading whitespace meaningful; retain it rather than merge different code.
const normalized = (value: string) => {
	const text = value.replace(/\r\n?/g, "\n");
	return /(?:^|\n)(?: {4}|\t| {0,3}(?:`{3,}|~{3,}))/.test(text) ? text.replace(/^\n+|\n+$/g, "") : text.trim();
};
const cardFingerprint = (card: Pick<StudyCardDraft, "question" | "answer">) => hash({ version: 1, question: normalized(card.question), answer: normalized(card.answer) });
const fail = (code: ConstructorParameters<typeof StudyCardImportError>[0], message: string): never => { throw new StudyCardImportError(code, message); };
const errors: Record<StudyCardImportErrorCode, string> = {
	flashcards_unavailable: "Flashcards is unavailable. Enable it in Settings → Plugins and retry.",
	import_interrupted: "The card import could not be confirmed. Retry to reconcile the same import safely.",
	native_deleted: "Some associated cards or their deck were removed in Flashcards. They were not recreated.",
	source_changed: "This practical sheet changed. Reload it before importing its current cards.",
};

/** One writer owns each profile; serialize asynchronous imports even when Next
 * loads another copy of the service in the same Node process. */
const lockKey = Symbol.for("learnharness.study-card-import.locks");
const globalLocks = globalThis as typeof globalThis & { [lockKey]?: Map<string, Promise<void>> };
const locks = globalLocks[lockKey] ??= new Map<string, Promise<void>>();
function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
	const previous = locks.get(key) ?? Promise.resolve();
	const result = previous.then(work, work);
	const tail = result.then(() => undefined, () => undefined);
	locks.set(key, tail);
	void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
	return result;
}

export function createStudyCardImportService(dependencies: StudyCardImportDependencies) {
	const directory = path.resolve(/* turbopackIgnore: true */ dependencies.directory);
	const timeout = dependencies.operationTimeoutMs ?? 10_000;
	if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 60_000) fail("invalid_input", "Invalid card import timeout.");
	const now = () => (dependencies.now?.() ?? new Date()).toISOString();
	const filename = (sheetId: string) => {
		if (!id.safeParse(sheetId).success) fail("invalid_input", "Invalid practical sheet identity.");
		return path.join(/* turbopackIgnore: true */ directory, `${sheetId}.json`);
	};
	const checkDirectory = (create: boolean) => {
		try {
			if (create) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
			const stat = fs.lstatSync(directory);
			if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe card-link directory");
			if (create) fs.chmodSync(directory, 0o700);
			return true;
		} catch (error) {
			if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
			return fail("storage_unavailable", "The card-link directory could not be accessed safely.");
		}
	};
	const read = (sheetId: string): Ledger | null => {
		const file = filename(sheetId);
		if (!checkDirectory(false)) return null;
		let descriptor: number | undefined;
		try {
			descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
			const stat = fs.fstatSync(descriptor);
			if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("Unsafe card-link file");
			const value = ledgerSchema.parse(JSON.parse(fs.readFileSync(descriptor, "utf8")));
			if (value.sheetId !== sheetId || new Set(value.cards.map(card => card.fingerprint)).size !== value.cards.length
				|| new Set(value.attempts.map(attempt => attempt.requestId)).size !== value.attempts.length
				|| value.cards.some(card => Boolean(card.propositionId) !== Boolean(card.cueId))) throw new Error("Inconsistent card links");
			return value;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			return fail("storage_unavailable", "The card links could not be read safely. Existing records were preserved.");
		} finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
	};
	const save = (ledger: Ledger) => {
		checkDirectory(true);
		ledger.updatedAt = now();
		const parsed = ledgerSchema.safeParse(ledger);
		if (!parsed.success) fail("limit_reached", "The card-link ledger is full or invalid. Existing records were preserved.");
		const text = JSON.stringify(parsed.data, null, "\t");
		if (Buffer.byteLength(text) > MAX_BYTES) fail("limit_reached", "The card-link ledger is full. Existing records were preserved.");
		try {
			const file = filename(ledger.sheetId);
			if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error("Unsafe card-link file");
			writeFileAtomicSync(file, text, { mode: 0o600 });
			if (process.platform !== "win32") {
				const fd = fs.openSync(directory, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
			}
		} catch { fail("storage_unavailable", "The card links could not be saved. Retry the same import to reconcile its result."); }
	};
	const requiredSheet = (sheetId: string): StudySheet => {
		filename(sheetId);
		const sheet = dependencies.study.getSheet(sheetId);
		if (!sheet || sheet.id !== sheetId) return fail("not_found", "This practical sheet was not found.");
		if (sheet.archivedAt) return fail("not_ready", "Restore this practical sheet before reviewing or importing its cards.");
		const checkpoint = dependencies.study.getCheckpoint(sheet.checkpointId);
		if (!checkpoint || checkpoint.status !== "confirmed" || checkpoint.source.sourceDigest !== sheet.sourceDigest
			|| sheet.source.sourceDigest !== sheet.sourceDigest || checkpoint.source.chatId !== sheet.chatId || checkpoint.source.nodeId !== sheet.nodeId) {
			return fail("not_ready", "The practical sheet has no confirmed source checkpoint.");
		}
		const evidence = new Set(checkpoint.source.evidence.map(item => item.id));
		if (!Array.isArray(sheet.cardDrafts) || sheet.cardDrafts.length > 24 || sheet.cardDrafts.some(card => typeof card.question !== "string" || !normalized(card.question)
			|| card.question.length > 4000 || typeof card.answer !== "string" || !normalized(card.answer) || card.answer.length > 8000
			|| !Array.isArray(card.evidenceIds) || !card.evidenceIds.length || card.evidenceIds.some(value => !evidence.has(value)))) {
			return fail("not_ready", "The practical sheet contains invalid card sources.");
		}
		return structuredClone(sheet);
	};
	const currentSheet = (sheet: StudySheet) => {
		const current = dependencies.study.getSheet(sheet.id);
		return !!current && !current.archivedAt && current.version === sheet.version && current.revision === sheet.revision && current.sourceDigest === sheet.sourceDigest;
	};
	const selectedCards = (sheet: StudySheet) => {
		const cards = new Map<string, StudyCardDraft>();
		for (const draft of sheet.cardDrafts) {
			const fingerprint = cardFingerprint(draft), previous = cards.get(fingerprint);
			cards.set(fingerprint, previous ? { ...previous, evidenceIds: [...new Set([...previous.evidenceIds, ...draft.evidenceIds])].sort() } : structuredClone(draft));
		}
		return cards;
	};
	const occurrence = (sheet: StudySheet, evidenceIds: string[]): StudyCardProvenance => ({ sheetVersion: sheet.version, checkpointId: sheet.checkpointId, sourceDigest: sheet.sourceDigest, evidenceIds: [...new Set(evidenceIds)].sort() });
	const matches = (entry: StudyCardProvenance, sheet: StudySheet) => entry.sheetVersion === sheet.version && entry.sourceDigest === sheet.sourceDigest && entry.checkpointId === sheet.checkpointId;
	const available = (ledger: Ledger, card: CardIntent, state: FlashcardsState) => {
		const deck = state.decks.find(item => item.id === ledger.deck.deckId);
		const proposition = state.propositions.find(item => item.id === card.propositionId);
		const cue = proposition?.cues.find(item => item.id === card.cueId);
		return Boolean(deck && proposition && !proposition.archived && cue && !("deleted" in cue && cue.deleted) && deck.propositionIds.includes(proposition.id));
	};
	const view = (sheet: StudySheet, ledger: Ledger | null, state: FlashcardsState | null, override?: { status: StudyCardImportStatus; errorCode?: StudyCardImportErrorCode }): StudyCardImportView => {
		const selected = selectedCards(sheet);
		const attempt = ledger?.attempts.findLast(item => item.sheetVersion === sheet.version && item.sheetRevision === sheet.revision && item.sourceDigest === sheet.sourceDigest);
		const cards = (ledger?.cards ?? []).filter(card => card.propositionId && card.cueId).map(card => {
			const cue = state?.propositions.find(item => item.id === card.propositionId)?.cues.find(item => item.id === card.cueId);
			return {
				fingerprint: card.fingerprint, propositionId: card.propositionId!, cueId: card.cueId!,
				available: Boolean(ledger && state && available(ledger, card, state)),
				current: selected.has(card.fingerprint) && card.provenance.some(entry => matches(entry, sheet)),
				modifiedInFlashcards: !!cue && cardFingerprint(cue) !== card.fingerprint,
				provenance: structuredClone(card.provenance),
			};
		});
		const importedCards = cards.filter(card => card.current && card.available).length;
		const missing = cards.some(card => card.current && !card.available);
		let status: StudyCardImportStatus = override?.status ?? attempt?.status ?? (selected.size ? "not_imported" : "empty");
		let errorCode = override?.errorCode ?? attempt?.errorCode;
		if (!selected.size) { status = "empty"; errorCode = undefined; }
		else if (state && attempt?.status === "ready" && (importedCards !== selected.size || missing)) {
			status = importedCards ? "partial" : "deleted"; errorCode = "native_deleted";
		} else if (status === "importing") { status = "partial"; errorCode = "import_interrupted"; }
		return {
			sheetId: sheet.id, sheetVersion: sheet.version, sheetRevision: sheet.revision, sourceDigest: sheet.sourceDigest,
			status, deckId: ledger?.deck.deckId ?? null, totalCards: selected.size, importedCards,
			retainedCards: cards.filter(card => !card.current && card.available).length,
			canReview: importedCards > 0 && state !== null && status !== "stale" && status !== "blocked",
			updatedAt: ledger?.updatedAt ?? null, cards,
			...(errorCode ? { error: { code: errorCode, message: errors[errorCode] } } : {}),
		};
	};
	const native = async <T>(operation: () => Promise<T>): Promise<T> => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([Promise.resolve().then(operation), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Card import timeout")), timeout); })]);
		} finally { clearTimeout(timer); }
	};
	const getUnlocked = async (sheetId: string) => {
		const sheet = requiredSheet(sheetId), ledger = read(sheetId);
		if (!ledger) return view(sheet, null, null);
		try { return view(sheet, ledger, await native(() => dependencies.flashcards.getState())); }
		catch { return view(sheet, ledger, null, { status: "blocked", errorCode: "flashcards_unavailable" }); }
	};
	return {
		get(sheetId: string): Promise<StudyCardImportView> { return serial(directory, () => getUnlocked(sheetId)); },
		import(input: StudyCardImportInput): Promise<StudyCardImportView> {
			return serial(directory, async () => {
				if (!requestId.safeParse(input.requestId).success || !revision.safeParse(input.sheetVersion).success || !revision.safeParse(input.expectedSheetRevision).success) fail("invalid_input", "Invalid card import request.");
				const sheet = requiredSheet(input.sheetId), selected = selectedCards(sheet);
				const signature = hash({ sheetId: input.sheetId, sheetVersion: input.sheetVersion, sheetRevision: input.expectedSheetRevision });
				let ledger = read(sheet.id);
				let attempt = ledger?.attempts.find(item => item.requestId === input.requestId);
				if (attempt && attempt.signature !== signature) fail("conflict", "This request ID belongs to a different card import.");
				if (sheet.version !== input.sheetVersion || sheet.revision !== input.expectedSheetRevision) fail("conflict", "This practical sheet changed. Reload it before importing cards.");
				if (!ledger) ledger = {
					schemaVersion: 1, sheetId: sheet.id, updatedAt: now(),
					deck: { requestId: `study-deck-v1:${hash(sheet.id)}`, name: sheet.content.title.slice(0, 500) }, cards: [], attempts: [],
				};
				if (!attempt) {
					if (ledger.attempts.length >= MAX_ATTEMPTS) fail("limit_reached", "This practical sheet has reached its card import history limit.");
					attempt = { requestId: input.requestId, signature, sheetVersion: sheet.version, sheetRevision: sheet.revision, sourceDigest: sheet.sourceDigest, status: "importing", createdAt: now(), updatedAt: now() };
					ledger.attempts.push(attempt);
				}
				const finish = (status: Attempt["status"], state: FlashcardsState | null, errorCode?: StudyCardImportErrorCode) => {
					attempt!.status = status; attempt!.updatedAt = now();
					if (errorCode) attempt!.errorCode = errorCode; else delete attempt!.errorCode;
					save(ledger!); return view(sheet, ledger!, state, { status, errorCode });
				};
				if (!selected.size) return finish("empty", null);
				attempt.status = "importing"; delete attempt.errorCode; attempt.updatedAt = now();
				save(ledger); // Receipt and fixed deck payload precede every external mutation.
				let state: FlashcardsState;
				try { state = await native(() => dependencies.flashcards.getState()); }
				catch { return finish("blocked", null, "flashcards_unavailable"); }
				if (!currentSheet(sheet)) return finish("stale", state, "source_changed");
				try {
					if (!ledger.deck.deckId) {
						const created = await native(() => dependencies.flashcards.createDeck({ name: ledger!.deck.name, requestId: ledger!.deck.requestId }));
						ledger.deck.deckId = created.deckId; state = created.state; save(ledger);
					}
					if (!state.decks.some(deck => deck.id === ledger!.deck.deckId)) return finish("deleted", state, "native_deleted");
					for (const [fingerprint, draft] of selected) {
						if (!currentSheet(sheet)) return finish("stale", state, "source_changed");
						let card = ledger.cards.find(item => item.fingerprint === fingerprint);
						if (!card) {
							if (ledger.cards.length >= MAX_CARDS) fail("limit_reached", "This practical sheet has reached its associated card limit.");
							card = { fingerprint, requestId: `study-card-v1:${hash(sheet.id)}:${fingerprint}`, name: draft.question.trim().slice(0, 500), question: draft.question, answer: draft.answer, provenance: [occurrence(sheet, draft.evidenceIds)] };
							ledger.cards.push(card);
						} else if (!card.provenance.some(entry => matches(entry, sheet))) card.provenance.push(occurrence(sheet, draft.evidenceIds));
						save(ledger); // Persist the exact original payload before awaiting its receipt.
						if (!card.propositionId || !card.cueId) {
							const created = await native(() => dependencies.flashcards.createCard({ deckId: ledger!.deck.deckId!, name: card!.name, question: card!.question, answer: card!.answer, requestId: card!.requestId }));
							card.propositionId = created.propositionId; card.cueId = created.cueId; state = created.state; save(ledger);
						}
						if (!available(ledger, card, state)) return finish("partial", state, "native_deleted");
					}
					if (!currentSheet(sheet)) return finish("stale", state, "source_changed");
					return finish("ready", state);
				} catch (error) {
					if (error instanceof StudyCardImportError && ["storage_unavailable", "limit_reached"].includes(error.code)) throw error;
					return finish("partial", state, "import_interrupted");
				}
			});
		},
		async reviewScope(sheetId: string): Promise<FlashcardsReviewScope> {
			const value = await serial(directory, () => getUnlocked(sheetId));
			if (!value.canReview || !value.deckId) return fail("not_ready", "This practical sheet has no available associated cards. Import or restore its cards first.");
			const selected = value.cards.filter(card => card.current && card.available);
			return { deckIds: [value.deckId], propositionIds: [...new Set(selected.map(card => card.propositionId))], cueIds: [...new Set(selected.map(card => card.cueId))] };
		},
	};
}

export type StudyCardImportService = ReturnType<typeof createStudyCardImportService>;
