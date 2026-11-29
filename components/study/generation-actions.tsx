"use client";

import { useRef, useState } from "react";
import { useTranslate } from "@/components/i18n";
import { useModelCatalog } from "@/components/model-catalog";
import { useSettingsDialog } from "@/components/settings/settings-context";
import { HostDialog } from "@/components/host-dialog";
import { studyRequest } from "@/lib/study-client";
import type { StudyCheckpoint, StudyGeneration, StudySheet } from "@/src/core";
import { generationLabels, newStudyRequestId, StudyButton, StudyFailure, StudyLink, StudyLoading, useStudyDate, useStudyResource, type StudyRequester } from "./common";
import type { StudySourceList } from "@/src/core";
import { SheetContentView } from "./sheet-content";

export function GenerationStatus({ generation, request = studyRequest, onChanged }: { generation: StudyGeneration; request?: StudyRequester; onChanged: () => void }) {
	const tr = useTranslate();
	const date = useStudyDate();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const cancelling = useRef(false);
	const active = generation.state === "queued" || generation.state === "running";
	return <div className="mt-3 rounded-md border border-border bg-card px-3 py-3" data-testid="study-generation-status">
		<div className="flex flex-wrap items-center justify-between gap-2">
			<p role={active ? "status" : undefined} className="font-prose text-sm font-semibold">{tr(generationLabels[generation.state])}</p>
			<time dateTime={generation.updatedAt} className="text-xs text-muted-foreground">{date(generation.updatedAt)}</time>
		</div>
		{generation.state === "blocked" && <p className="mt-2 font-prose text-sm leading-relaxed">{tr("Review your AI connection and automatic generation settings before continuing.")}</p>}
		{generation.state === "interrupted" && <p className="mt-2 font-prose text-sm leading-relaxed">{tr("This creation stopped when the server restarted. No new AI request was started automatically.")}</p>}
		{generation.state === "ready" && !generation.appliedSheetId && <p className="mt-2 font-prose text-sm leading-relaxed">{tr("A result is available, but newer changes prevented it from replacing the saved sheet.")}</p>}
		{generation.result && !generation.appliedSheetId && <details className="mt-3 min-w-0">
			<summary className="min-h-11 cursor-pointer py-3 font-prose text-sm underline underline-offset-4">{tr("View generated proposal")}</summary>
			<h3 className="mb-4 break-words font-title text-2xl">{generation.result.title}</h3><SheetContentView content={generation.result} />
		</details>}
		{generation.appliedSheetId && <StudyLink className="mt-3" href={`/study/${encodeURIComponent(generation.appliedSheetId)}`}>{tr("Open practical sheet")}</StudyLink>}
		{active && <StudyButton className="mt-3" variant="outline" disabled={busy} aria-busy={busy} onClick={() => {
			if (cancelling.current) return;
			cancelling.current = true; setBusy(true); setError(undefined);
			void request<StudyGeneration>(`generations/${encodeURIComponent(generation.id)}/cancel`, { method: "POST", body: {} }).then(onChanged, setError).finally(() => { cancelling.current = false; setBusy(false); });
		}}>{tr("Cancel creation")}</StudyButton>}
		{Boolean(error) && <StudyFailure error={error} onRetry={onChanged} />}
	</div>;
}

function GenerationDialog({ checkpoint, sheet, regenerate, request, onChanged, onClose }: {
	checkpoint: StudyCheckpoint; sheet?: StudySheet | null; regenerate: boolean; request: StudyRequester;
	onChanged: () => void; onClose: () => void;
}) {
	const tr = useTranslate();
	const { catalog, failed, refresh } = useModelCatalog();
	const { open: openSettings } = useSettingsDialog();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const cancelled = useRef<HTMLButtonElement>(null);
	const pending = useRef(false);
	const context = useStudyResource<StudySourceList>(sheet === undefined ? `sources?chatId=${encodeURIComponent(checkpoint.source.chatId)}` : null, request);
	const sourceNode = context.data?.nodes.find(node => node.nodeId === checkpoint.source.nodeId);
	const existingSheet = sheet === undefined ? sourceNode?.sheet : null;
	const checkingSource = sheet === undefined && !context.data;
	const body = useRef({
		checkpointId: checkpoint.id, expectedCheckpointRevision: checkpoint.revision,
		expectedSheetRevision: sheet?.revision ?? null, requestId: newStudyRequestId(),
		...(regenerate ? { regenerate: true, replaceEdited: sheet?.origin === "manual" } : {}),
	});
	const model = catalog?.slots.cheap?.model;
	const modelName = model ? catalog?.models.find(value => value.provider === model.provider && value.id === model.id)?.name ?? `${model.provider}:${model.id}` : null;
	const create = async () => {
		if (pending.current || !model || checkingSource || existingSheet || context.error || (sheet === undefined && !sourceNode)) return;
		pending.current = true; setBusy(true); setError(undefined);
		try {
			// A network-uncertain retry keeps this request ID. It can only
			// reconcile the same accepted task, never create another charge.
			await request<StudyGeneration>("generations", { method: "POST", body: body.current });
			onChanged(); onClose();
		} catch (failure) { setError(failure); }
		finally { pending.current = false; setBusy(false); }
	};
	return <HostDialog open onClose={() => { if (busy) return "blocked"; onClose(); return "closed"; }} aria-label={tr(regenerate ? "Create a new sheet version?" : "Create practical sheet?")} initialFocusRef={cancelled}
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-black/40 p-4" }}
		frame={<div className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-5 shadow-xl" />}>
		<h2 className="font-prose text-lg font-semibold">{tr(regenerate ? "Create a new sheet version?" : "Create practical sheet?")}</h2>
		<p className="mt-3 break-words font-prose text-base">{checkpoint.source.nodeTitle}</p>
		<p className="mt-2 font-prose text-sm leading-relaxed text-muted-foreground">{tr("Uses the explanations and answers saved for this step. Creating the sheet uses your configured AI connection and its usage limits.")}</p>
		{checkingSource && !context.error && <StudyLoading message="Checking the saved sheet…" />}
		{Boolean(context.error) && <StudyFailure error={context.error} onRetry={context.refresh} />}
		{existingSheet && <div className="mt-3 font-prose text-sm"><p>{tr("A practical sheet already exists for this step. Open it to review or create a new version.")}</p><StudyLink className="mt-3" href={`/study/${encodeURIComponent(existingSheet.id)}`}>{tr("Open practical sheet")}</StudyLink></div>}
		{regenerate && <p className="mt-3 font-prose text-sm leading-relaxed">{tr(sheet?.origin === "manual" ? "Your edited sheet will be replaced by a new generated version. The current version remains in history." : "A new version will be created. The current version remains in history.")}</p>}
		<div className="mt-4 min-h-16 rounded-md border border-border px-3 py-3 font-prose text-sm leading-relaxed">
			<p className="font-semibold">{tr("AI model")}</p>
			{modelName ? <p className="mt-1 break-words">{modelName}</p> : <p className="mt-1 text-muted-foreground">{tr(failed ? "The model setting could not be checked." : catalog ? "No economical model is configured." : "Checking the configured model…")}</p>}
			{failed && <StudyButton className="mt-2" variant="outline" onClick={refresh}>{tr("Try again")}</StudyButton>}
		</div>
		{!model && catalog && <StudyButton className="mt-3" variant="outline" onClick={() => { onClose(); openSettings("agent"); }}>{tr("Configure AI model")}</StudyButton>}
		{Boolean(error) && <StudyFailure error={error} />}
		<div className="mt-5 flex flex-wrap justify-end gap-2">
			<StudyButton ref={cancelled} variant="ghost" disabled={busy} onClick={onClose}>{tr("Cancel")}</StudyButton>
			<StudyButton className="min-w-36" disabled={busy || !model || failed || checkingSource || Boolean(existingSheet) || Boolean(context.error) || (sheet === undefined && !sourceNode)} aria-busy={busy} onClick={() => void create()}>{tr(error ? "Check creation request" : regenerate ? "Create new version" : "Create sheet")}</StudyButton>
		</div>
	</HostDialog>;
}

export function GenerationAction({ checkpoint, sheet, regenerate = false, disabled = false, request = studyRequest, onChanged }: {
	checkpoint: StudyCheckpoint; sheet?: StudySheet | null; regenerate?: boolean; disabled?: boolean;
	request?: StudyRequester; onChanged: () => void;
}) {
	const tr = useTranslate();
	const [open, setOpen] = useState(false);
	return <>
		<StudyButton variant="outline" disabled={disabled || checkpoint.status !== "confirmed"} onClick={() => setOpen(true)}>{tr(regenerate ? "Create new version" : "Create practical sheet")}</StudyButton>
		{open && <GenerationDialog checkpoint={checkpoint} sheet={sheet} regenerate={regenerate} request={request} onChanged={onChanged} onClose={() => setOpen(false)} />}
	</>;
}
