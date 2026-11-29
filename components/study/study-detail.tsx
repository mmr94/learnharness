"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslate } from "@/components/i18n";
import { useSettingsDialog } from "@/components/settings/settings-context";
import { HostDialog } from "@/components/host-dialog";
import { studyRequest, StudyRequestError } from "@/lib/study-client";
import type { StudyCheckpoint, StudyGeneration, StudyPage, StudySheet, StudySheetContent, StudySheetVersion } from "@/src/core";
import type { StudySheetDetail } from "@/src/core";
import type { StudyCardImportView } from "@/src/core";
import { GenerationAction, GenerationStatus } from "./generation-actions";
import { sameSheetContent } from "./drafts";
import { SheetEditorDialog } from "./sheet-editor";
import { SheetContentView, SheetSourceList } from "./sheet-content";
import { newStudyRequestId, StudyButton, StudyFailure, StudyLink, StudyLoading, StudyShell, useStudyDate, useStudyResource, useStudyUpdates, type StudyRequester } from "./common";
import { CheckpointPanel } from "./checkpoint-panel";

export function safeStudyReturnTo(value: string | undefined) {
	if (!value || value.length > 2_000 || /[\\\u0000-\u001f\u007f]/.test(value)) return "/study";
	try { const url = new URL(value, "https://learnharness.invalid"); return url.origin === "https://learnharness.invalid" && url.pathname === "/study" && !url.hash ? `${url.pathname}${url.search}` : "/study"; }
	catch { return "/study"; }
}

export function StudyDetail({ sheetId, returnTo, request = studyRequest }: { sheetId: string; returnTo?: string; request?: StudyRequester }) {
	const tr = useTranslate();
	const date = useStudyDate();
	const [editing, setEditing] = useState(false);
	const [archiveConfirm, setArchiveConfirm] = useState(false);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<unknown>();
	const [notice, setNotice] = useState<string | null>(null);
	const [historyOpen, setHistoryOpen] = useState(false);
	const [historyOffset, setHistoryOffset] = useState(0);
	const archiveCancel = useRef<HTMLButtonElement>(null);
	const mutating = useRef(false);
	const resource = useStudyResource<StudySheetDetail>(`sheets/${encodeURIComponent(sheetId)}`, request);
	const sheet = resource.data;
	const checkpoint = useStudyResource<StudyCheckpoint>(sheet ? `checkpoints/${encodeURIComponent(sheet.checkpointId)}` : null, request);
	const generations = useStudyResource<StudyPage<StudyGeneration>>(sheet ? "generations?offset=0&limit=50" : null, request);
	const history = useStudyResource<StudyPage<StudySheetVersion>>(historyOpen ? `sheets/${encodeURIComponent(sheetId)}/history?offset=${historyOffset}&limit=5` : null, request);
	const refresh = useCallback(() => { resource.refresh(); checkpoint.refresh(); generations.refresh(); history.refresh(); }, [resource.refresh, checkpoint.refresh, generations.refresh, history.refresh]);
	useStudyUpdates(refresh);
	const generation = generations.data?.items.find(value => value.checkpointId === sheet?.checkpointId);
	const backHref = safeStudyReturnTo(returnTo);
	const save = async (content: StudySheetContent, expectedRevision: number) => {
		let saved: StudySheetDetail;
		try { saved = await request<StudySheetDetail>(`sheets/${encodeURIComponent(sheetId)}`, { method: "PATCH", body: { expectedRevision, content } }); }
		catch (error) {
			if (!(error instanceof StudyRequestError) || !error.uncertain) throw error;
			// The update may have committed before its response was lost. Read
			// the canonical value; never blindly repeat an editorial mutation.
			const current = await request<StudySheetDetail>(`sheets/${encodeURIComponent(sheetId)}`);
			if (current.revision <= expectedRevision || !sameSheetContent(current.content, content)) throw error;
			saved = current;
		}
		resource.replace(saved); setEditing(false); setNotice("Changes saved."); history.refresh();
	};
	const archive = async (archived: boolean) => {
		if (!sheet || mutating.current) return;
		mutating.current = true; setBusy(true); setFailure(undefined); setNotice(null);
		try {
			let saved: StudySheetDetail;
			try { saved = await request<StudySheetDetail>(`sheets/${encodeURIComponent(sheetId)}/archive`, { method: "POST", body: { expectedRevision: sheet.revision, archived } }); }
			catch (error) {
				if (!(error instanceof StudyRequestError) || !error.uncertain) throw error;
				const current = await request<StudySheetDetail>(`sheets/${encodeURIComponent(sheetId)}`);
				if (current.revision <= sheet.revision || Boolean(current.archivedAt) !== archived) throw error;
				saved = current;
			}
			resource.replace(saved); setArchiveConfirm(false); setNotice(archived ? "Sheet archived. Its existing cards remain in Flashcards." : "Sheet restored.");
		} catch (error) { setFailure(error); resource.refresh(); }
		finally { mutating.current = false; setBusy(false); }
	};
	return <StudyShell title={sheet?.content.title ?? tr(resource.loading ? "Loading practical sheet…" : "Practical sheet")} back backHref={backHref}
		actions={sheet && <><StudyButton variant="outline" disabled={busy || Boolean(sheet.archivedAt)} onClick={() => setEditing(true)}>{tr("Edit sheet")}</StudyButton><StudyButton variant="ghost" disabled={busy} aria-busy={busy} onClick={() => sheet.archivedAt ? void archive(false) : setArchiveConfirm(true)}>{tr(sheet.archivedAt ? "Restore sheet" : "Archive sheet")}</StudyButton></>}>
		{resource.loading && !sheet && <StudyLoading message="Loading practical sheet…" />}
		{Boolean(resource.error) && <StudyFailure error={resource.error} onRetry={resource.refresh}><StudyLink className="mt-3" href={backHref}>{tr("Back to practical sheets")}</StudyLink></StudyFailure>}
		{Boolean(failure) && !archiveConfirm && <StudyFailure error={failure} onRetry={resource.refresh} />}
		{notice && <p role="status" className="mb-5 rounded-md border border-border px-4 py-3 font-prose text-sm leading-relaxed">{tr(notice)}</p>}
		{sheet && <>
			<div className="mb-6 flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground"><span>{tr("Version {value0}", { value0: sheet.version })}</span><span>{tr(sheet.origin === "manual" ? "Edited by you" : "Created with AI")}</span><time dateTime={sheet.updatedAt}>{date(sheet.updatedAt)}</time></div>
			{sheet.archivedAt && <p className="mb-5 rounded-md border border-border px-4 py-3 font-prose text-base leading-relaxed">{tr("This sheet is archived. Restore it to edit it or review its associated cards.")}</p>}
			{sheet.sourceStatus !== "current" && <div role="status" className="mb-6 rounded-md border border-border bg-card px-4 py-3 font-prose text-base leading-relaxed">
				<p>{tr(sheet.sourceStatus === "missing" ? "The original lesson or its source material is no longer available. This saved sheet is kept." : "The lesson changed after this sheet was created. Review the latest step before creating another version.")}</p>
				{sheet.sourceStatus === "stale" && <details className="mt-2"><summary className="min-h-11 cursor-pointer py-3 underline underline-offset-4">{tr("Review latest step")}</summary><CheckpointPanel chatId={sheet.chatId} nodeId={sheet.nodeId} request={request} /></details>}
			</div>}
			<SheetContentView content={sheet.content} />
			<CardImportPanel key={`${sheet.id}:${sheet.version}:${sheet.revision}`} sheet={sheet} request={request} />
			{!sheet.archivedAt && sheet.sourceStatus === "current" && checkpoint.data && <div className="mt-7 border-t border-border pt-5">
				<GenerationAction checkpoint={checkpoint.data} sheet={sheet} regenerate request={request} onChanged={refresh} disabled={generation?.state === "running" || generation?.state === "queued"} />
				<p className="mt-2 font-prose text-sm leading-relaxed text-muted-foreground">{tr("A generated sheet is a learning aid, not evidence of mastery. Check its examples against the lesson.")}</p>
			</div>}
			{generation && <GenerationStatus generation={generation} request={request} onChanged={refresh} />}
			<SheetSourceList source={sheet.source} />
			<section className="mt-7 border-t border-border pt-4">
				<StudyButton variant="ghost" aria-expanded={historyOpen} aria-controls="study-sheet-history" onClick={() => setHistoryOpen(value => !value)}>{tr("Version history")}</StudyButton>
				{historyOpen && <div id="study-sheet-history" className="mt-4">
					{history.loading && !history.data && <StudyLoading message="Loading version history…" />}
					{Boolean(history.error) && <StudyFailure error={history.error} onRetry={history.refresh} />}
					{history.data && <>
						<ul className="space-y-3">{history.data.items.map(version => <li key={version.version} className="rounded-md border border-border p-4">
							<details><summary className="min-h-11 cursor-pointer font-prose text-base"><span>{tr("Version {value0}", { value0: version.version })}</span><time dateTime={version.createdAt} className="ml-3 text-sm text-muted-foreground">{date(version.createdAt)}</time></summary><div className="mt-4"><h3 className="mb-5 break-words font-title text-2xl">{version.content.title}</h3><SheetContentView content={version.content} /></div></details>
						</li>)}</ul>
						{history.data.items.length === 0 && <p className="font-prose text-sm text-muted-foreground">{tr("No earlier versions are recorded.")}</p>}
						<div className="mt-3 flex gap-2"><StudyButton variant="outline" disabled={historyOffset === 0 || history.loading} onClick={() => setHistoryOffset(value => Math.max(0, value - 5))}>{tr("Previous")}</StudyButton><StudyButton variant="outline" disabled={historyOffset + history.data.items.length >= history.data.total || history.loading} onClick={() => setHistoryOffset(value => value + 5)}>{tr("Next")}</StudyButton></div>
					</>}
				</div>}
			</section>
		</>}
		{editing && sheet && <SheetEditorDialog sheet={sheet} onSave={save} onClose={() => setEditing(false)} onReload={() => { setEditing(false); resource.refresh(); }} />}
		<HostDialog open={archiveConfirm} onClose={() => { if (busy) return "blocked"; setArchiveConfirm(false); return "closed"; }} aria-label={tr("Archive practical sheet?")} initialFocusRef={archiveCancel}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-black/40 p-4" }} frame={<div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl" />}>
			<h2 className="font-prose text-lg font-semibold">{tr("Archive practical sheet?")}</h2>
			<p className="mt-3 break-words font-prose text-base">{sheet?.content.title}</p>
			<p className="mt-2 font-prose text-sm leading-relaxed text-muted-foreground">{tr("The sheet will leave the active library. You can restore it from Archived sheets. Existing Flashcards and their review history are kept.")}</p>
			{Boolean(failure) && <StudyFailure error={failure} />}
			<div className="mt-5 flex flex-wrap justify-end gap-2"><StudyButton ref={archiveCancel} variant="ghost" disabled={busy} onClick={() => setArchiveConfirm(false)}>{tr("Cancel")}</StudyButton><StudyButton variant="outline" disabled={busy} aria-busy={busy} onClick={() => void archive(true)}>{tr("Archive sheet")}</StudyButton></div>
		</HostDialog>
	</StudyShell>;
}

function CardImportPanel({ sheet, request }: { sheet: StudySheet; request: StudyRequester }) {
	const tr = useTranslate();
	const { locale } = useLocale();
	const number = (value: number) => new Intl.NumberFormat(locale).format(value);
	const { open: openSettings } = useSettingsDialog();
	const cards = useStudyResource<StudyCardImportView>(sheet.archivedAt ? null : `sheets/${encodeURIComponent(sheet.id)}/cards`, request);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<unknown>();
	const pending = useRef(false);
	const attempt = useRef<{ version: number; expectedRevision: number; requestId: string } | null>(null);
	useStudyUpdates(cards.refresh);
	useEffect(() => {
		if (cards.data?.status === "ready" && cards.data.sheetVersion === sheet.version) { attempt.current = null; setFailure(undefined); }
	}, [cards.data, sheet.version]);
	const importCards = async () => {
		if (pending.current) return;
		pending.current = true; setBusy(true); setFailure(undefined);
		attempt.current ??= { version: sheet.version, expectedRevision: sheet.revision, requestId: newStudyRequestId() };
		try { cards.replace(await request<StudyCardImportView>(`sheets/${encodeURIComponent(sheet.id)}/cards/import`, { method: "POST", body: attempt.current })); }
		catch (error) { setFailure(error); cards.refresh(); }
		finally { pending.current = false; setBusy(false); }
	};
	return <section className="mt-8 rounded-lg border border-border bg-card p-4 sm:p-5" aria-label={tr("Associated review cards")}>
		<h2 className="font-prose text-lg font-semibold">{tr("Associated review cards")}</h2>
		{sheet.archivedAt ? <p className="mt-2 font-prose text-base text-muted-foreground">{tr("Restore this sheet to manage its linked cards. Existing cards are kept in Flashcards.")}</p> : <>
			{cards.loading && !cards.data && <StudyLoading message="Checking associated cards…" />}
			{Boolean(cards.error) && <StudyFailure error={cards.error} onRetry={cards.refresh} />}
			{Boolean(failure) && <StudyFailure error={failure} onRetry={cards.refresh} />}
			{cards.data && <>
				<p className="mt-2 font-prose text-base leading-relaxed text-muted-foreground">{tr(cards.data.status === "empty" ? "No recall cards were proposed for this sheet." : cards.data.status === "ready" ? "The linked cards are ready for spaced review." : cards.data.status === "deleted" ? "Some linked cards were removed in Flashcards. They will not be recreated automatically." : cards.data.status === "blocked" ? "Flashcards is unavailable. Enable it in Settings to use associated review cards." : cards.data.status === "stale" ? "A new sheet version is available. Import its associated cards to update this review scope. Existing review history is kept." : cards.data.status === "partial" || cards.data.status === "importing" ? "The card import is not complete. Retry to reconcile the same import." : "Add the proposed recall cards to Flashcards. Reviewing existing cards does not call an AI model.")}</p>
				{cards.data.totalCards > 0 && <p className="mt-2 font-prose text-sm text-muted-foreground">{tr("{imported} of {total} cards linked", { imported: number(cards.data.importedCards), total: number(cards.data.totalCards) })}</p>}
				{cards.data.retainedCards > 0 && <p className="mt-2 font-prose text-sm text-muted-foreground">{tr("Cards from earlier versions are kept in Flashcards. This sheet's review opens its current associated cards.")}</p>}
				<div className="mt-4 flex flex-wrap gap-2">
					{cards.data.canReview && <StudyLink href={`/review?sheetId=${encodeURIComponent(sheet.id)}`}>{tr("Review this sheet")}</StudyLink>}
					{["not_imported", "partial", "importing", "stale"].includes(cards.data.status) && <StudyButton variant="outline" disabled={busy} aria-busy={busy} onClick={() => void importCards()}>{tr(cards.data.status === "not_imported" ? "Add cards to review" : cards.data.status === "stale" ? "Update associated cards" : "Resume card import")}</StudyButton>}
					{cards.data.status === "blocked" && <StudyButton variant="outline" onClick={() => openSettings("core-plugins")}>{tr("Open plugin settings")}</StudyButton>}
					<StudyLink variant="ghost" href="/plugins/flashcards/library">{tr("Open Flashcards")}</StudyLink>
				</div>
				<p className="mt-3 font-prose text-sm leading-relaxed text-muted-foreground">{tr("Editing a practical sheet does not overwrite cards you changed in Flashcards.")}</p>
			</>}
		</>}
	</section>;
}
