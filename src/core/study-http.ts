import type { StudyCheckpoint, StudySheet, StudyPage } from "./study.ts";

type ConceptSource = { chatId: string; messageId: string };
export type StudyConcept =
	| { kind: "automatic"; id: string; name: string; question: string; answer: string; source: ConceptSource }
	| { kind: "graph"; id: string; name: string; statement: string; source?: ConceptSource };
export interface StudyConceptPage extends StudyPage<StudyConcept> {
	pending: number;
	failed: number;
	cardsUnavailable: boolean;
}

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
