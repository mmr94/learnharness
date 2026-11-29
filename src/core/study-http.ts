import type { StudyCheckpoint, StudySheet } from "./study.ts";

/** Additional read projections computed from the current native session. */
export interface StudySourceNodeView {
	nodeId: string;
	title: string;
	hasEvidence: boolean;
	checkpoint: StudyCheckpoint | null;
	sheet: StudySheet | null;
}
export interface StudySourceList {
	chatId: string;
	title: string;
	nodes: StudySourceNodeView[];
}
export type StudySheetDetail = StudySheet & { sourceStatus: "current" | "missing" | "stale" };

/** Confirmation is durable even when the separate generation queue is unavailable. */
export type StudyCheckpointConfirmation = StudyCheckpoint & {
	generationProblem?: { code: "generation_unavailable"; message: string };
};
