"use client";

import { useCallback, useRef, useState } from "react";
import { useTranslate } from "@/components/i18n";
import { studyRequest, StudyRequestError } from "@/lib/study-client";
import type { StudyCheckpoint, StudyCheckpointConfirmation } from "@/src/core";
import type { StudySourceList, StudySourceNodeView } from "@/src/core";
import { StudyButton, StudyFailure, StudyLink, StudyLoading, useStudyResource, useStudyUpdates, type StudyRequester } from "./common";

/** The host mounts this panel only while the contextual lesson pane is open.
 * A position in the native plan is never interpreted as a passed checkpoint. */
export function CheckpointPanel({ chatId, nodeId, request = studyRequest }: { chatId: string; nodeId?: string; request?: StudyRequester }) {
	const tr = useTranslate();
	const source = useStudyResource<StudySourceList>(`sources?chatId=${encodeURIComponent(chatId)}`, request);
	const [busy, setBusy] = useState<string | null>(null);
	const [failure, setFailure] = useState<unknown>();
	const [notice, setNotice] = useState<string | null>(null);
	const pending = useRef(false);
	const refresh = useCallback(() => source.refresh(), [source.refresh]);
	useStudyUpdates(refresh);
	const act = async (node: StudySourceNodeView) => {
		if (pending.current) return;
		pending.current = true;
		setBusy(node.nodeId); setFailure(undefined); setNotice(null);
		try {
			if (node.checkpoint?.status === "proposed") {
				const confirmed = await request<StudyCheckpointConfirmation>(`checkpoints/${encodeURIComponent(node.checkpoint.id)}/confirm`, { method: "POST", body: { expectedRevision: node.checkpoint.revision } });
				if (confirmed.generationProblem) setFailure(new StudyRequestError(confirmed.generationProblem.code, confirmed.generationProblem.message));
				else setNotice("Step confirmed. Open practical sheets to follow its sheet generation.");
			} else {
				await request<StudyCheckpoint>("checkpoints", { method: "POST", body: { chatId, nodeId: node.nodeId } });
				setNotice("The step is ready for your confirmation.");
			}
			source.refresh();
		} catch (error) { setFailure(error); source.refresh(); }
		finally { pending.current = false; setBusy(null); }
	};
	const nodes = (source.data?.nodes ?? []).filter(node => (!nodeId || node.nodeId === nodeId) && (node.hasEvidence || node.checkpoint || node.sheet));
	return <section aria-label={tr("Step checkpoints")} className="min-w-0 space-y-3 p-4" data-testid="study-checkpoint-panel">
		<p className="font-prose text-sm leading-relaxed text-muted-foreground">{tr("Keep a practical sheet for each lesson step. Confirming a step records your choice; it does not certify mastery.")}</p>
		{source.loading && !source.data && <StudyLoading message="Loading lesson steps…" />}
		{Boolean(source.error) && <StudyFailure error={source.error} onRetry={source.refresh} />}
		{Boolean(failure) && <StudyFailure error={failure} onRetry={() => { setFailure(undefined); source.refresh(); }} />}
		{notice && <p role="status" className="font-prose text-sm leading-relaxed">{tr(notice)}</p>}
		{source.data && nodes.length === 0 && <p className="py-4 font-prose text-sm leading-relaxed text-muted-foreground">{tr("Teach or practise a step first. Its explanations and answers will become the sources of your practical sheet.")}</p>}
		<ul className="space-y-3">
			{nodes.map(node => <li key={node.nodeId} className="min-w-0 rounded-md border border-border px-3 py-3">
				<h3 className="break-words font-prose text-base font-semibold">{node.title}</h3>
				<p className="mt-1 text-xs text-muted-foreground">{tr(node.checkpoint?.status === "confirmed" ? "Step confirmed" : node.checkpoint ? "Your confirmation is needed" : "Lesson material available")}</p>
				<div className="mt-3 flex flex-wrap gap-2">
					{node.sheet && <StudyLink href={`/study/${encodeURIComponent(node.sheet.id)}`}>{tr("Open practical sheet")}</StudyLink>}
					{node.checkpoint?.status !== "confirmed" && <StudyButton type="button" variant="outline" disabled={busy !== null || !node.hasEvidence} aria-busy={busy === node.nodeId} onClick={() => void act(node)}>
						{tr(node.checkpoint ? "Confirm step" : "Prepare checkpoint")}
					</StudyButton>}
					{node.checkpoint?.status === "confirmed" && !node.sheet && <StudyLink href={`/study?tab=checkpoints&chatId=${encodeURIComponent(chatId)}`}>{tr("Create practical sheet")}</StudyLink>}
				</div>
			</li>)}
		</ul>
		<StudyLink href={`/study?chatId=${encodeURIComponent(chatId)}`}>{tr("All sheets for this lesson")}</StudyLink>
	</section>;
}
