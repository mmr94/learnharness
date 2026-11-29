import { StudyDomainError, type StudySourceSnapshot, type StudyStore } from "../../core/study.ts";
import type { StudyCheckpointConfirmation } from "../../core/study-http.ts";
import type { StudyGenerationStart } from "./generation.ts";

interface ConfirmationDependencies {
	store: Pick<StudyStore, "getCheckpoint" | "confirmCheckpoint" | "getPreferences" | "findSheetForSource">;
	inspectSource(source: StudySourceSnapshot): { status: "current" | "missing" | "stale" };
	startGeneration(input: StudyGenerationStart): Promise<unknown>;
	onConfirmed?(chatId: string): void;
}

export function createStudyCheckpointConfirmation(deps: ConfirmationDependencies) {
	return async (id: string, expectedRevision: number, locale: "fr" | "en" = "fr"): Promise<StudyCheckpointConfirmation> => {
		const checkpoint = deps.store.getCheckpoint(id);
		if (!checkpoint) throw new StudyDomainError("not_found", "This checkpoint is no longer available.");
		const inspection = deps.inspectSource(checkpoint.source);
		if (inspection.status === "missing") throw new StudyDomainError("source_missing", "This learning source is no longer available.");
		if (inspection.status !== "current") throw new StudyDomainError("source_stale", "This checkpoint source changed.");
		// Source inspection and the store's synchronous CAS do not yield to a
		// competing writer. Nothing below may undo this accepted confirmation.
		const confirmed = deps.store.confirmCheckpoint({ id, expectedRevision });
		try { deps.onConfirmed?.(confirmed.source.chatId); } catch { /* Observers do not own confirmation. */ }
		try {
			if (!deps.store.getPreferences().automaticGeneration) return confirmed;
			const sheet = deps.store.findSheetForSource(confirmed.source.chatId, confirmed.source.nodeId);
			// This is one live, explicit confirmation. Recovery and connecting a
			// model later never create a new attempt for this request identity.
			await deps.startGeneration({ checkpointId: confirmed.id, expectedCheckpointRevision: confirmed.revision,
				expectedSheetRevision: sheet?.revision ?? null, requestId: `confirmed_${confirmed.id}_${confirmed.revision}`, purpose: "automatic", locale });
			return confirmed;
		} catch {
			// Acceptance by the native worker may already be durable. Expose the
			// separate failure without dispatching a compensating second task.
			return { ...confirmed, generationProblem: { code: "generation_unavailable", message: "The checkpoint was confirmed, but its practical sheet could not be queued. Retry sheet generation from this checkpoint." } };
		}
	};
}
