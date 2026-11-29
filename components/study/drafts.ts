import type { StudySheetContent } from "@/src/core";

/** Same-tab recovery, following the opening-prompt stash. Account invalidation
 * clears the lh.* namespace; no background cleanup can recreate a cleared draft. */
export interface StudySheetDraft {
	schemaVersion: 1;
	sheetId: string;
	baseRevision: number;
	content: StudySheetContent;
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const fields = ["title", "objective", "essentialIdea", "method", "workedExample", "recallQuestion", "transferExercise"] as const;
const keyFor = (id: string) => `lh.studySheetDraft.${id}`;

function storageOrDefault(storage?: DraftStorage): DraftStorage | undefined {
	try { return storage ?? globalThis.sessionStorage; } catch { return undefined; }
}

export function readStudySheetDraft(sheetId: string, storage?: DraftStorage): StudySheetDraft | null {
	try {
		const raw = storageOrDefault(storage)?.getItem(keyFor(sheetId));
		if (!raw || raw.length > 600_000) return null;
		const draft = JSON.parse(raw) as Partial<StudySheetDraft>;
		if (draft.schemaVersion !== 1 || draft.sheetId !== sheetId || !Number.isInteger(draft.baseRevision) || Number(draft.baseRevision) < 1 || !draft.content) return null;
		if (!fields.every(field => typeof draft.content?.[field] === "string") || !Array.isArray(draft.content.pitfalls) || draft.content.pitfalls.length > 12 || !draft.content.pitfalls.every(value => typeof value === "string")) return null;
		return draft as StudySheetDraft;
	} catch { return null; }
}

export function writeStudySheetDraft(draft: StudySheetDraft, storage?: DraftStorage): boolean {
	try {
		const target = storageOrDefault(storage), raw = JSON.stringify(draft);
		if (!target || raw.length > 600_000) return false;
		target.setItem(keyFor(draft.sheetId), raw);
		return target.getItem(keyFor(draft.sheetId)) === raw;
	} catch { return false; }
}

export function clearStudySheetDraft(sheetId: string, storage?: DraftStorage) {
	try { storageOrDefault(storage)?.removeItem(keyFor(sheetId)); } catch { /* Keep editing usable when storage is denied. */ }
}

export function sameSheetContent(left: StudySheetContent, right: StudySheetContent) {
	return fields.every(field => left[field] === right[field]) && left.pitfalls.length === right.pitfalls.length && left.pitfalls.every((value, index) => value === right.pitfalls[index]);
}
