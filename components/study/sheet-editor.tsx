"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslate } from "@/components/i18n";
import { HostDialog } from "@/components/host-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StudyButton, studyErrorMessage } from "./common";
import { clearStudySheetDraft, readStudySheetDraft, sameSheetContent, writeStudySheetDraft, type StudySheetDraft } from "./drafts";
import { STUDY_CONTENT_LIMITS, type StudySheet, type StudySheetContent } from "@/src/core";
import { StudyRequestError } from "@/lib/study-client";

type TextField = Exclude<keyof StudySheetContent, "pitfalls">;
const fieldLabels: Record<TextField, string> = {
	title: "Sheet title", objective: "Objective", essentialIdea: "Key idea", method: "Method",
	workedExample: "Worked example", recallQuestion: "Recall question", transferExercise: "Transfer exercise",
};
const fieldOrder: TextField[] = ["title", "objective", "essentialIdea", "method", "workedExample", "recallQuestion", "transferExercise"];
const copyContent = (value: StudySheetContent): StudySheetContent => ({ ...value, pitfalls: [...value.pitfalls] });

export function validateSheetDraft(content: StudySheetContent): Partial<Record<keyof StudySheetContent, string>> {
	const errors: Partial<Record<keyof StudySheetContent, string>> = {};
	for (const field of fieldOrder) {
		if (!content[field].trim()) errors[field] = "This field is required.";
		else if (content[field].length > STUDY_CONTENT_LIMITS[field]) errors[field] = "This field is too long.";
	}
	if (content.pitfalls.length > STUDY_CONTENT_LIMITS.maxPitfalls || content.pitfalls.some(value => value.length > STUDY_CONTENT_LIMITS.pitfall)) errors.pitfalls = "Use up to 12 pitfalls, with one pitfall per line.";
	return errors;
}

/** Stateful form kept separate from its modal for focused interaction checks.
 * Neither locale changes nor a failed request reset authored content. */
export function SheetEditorForm({ sheet, onSave, onCancel, onReload, onStateChange }: {
	sheet: StudySheet;
	onSave: (content: StudySheetContent, expectedRevision: number) => Promise<void>;
	onCancel: () => void;
	onReload?: () => void;
	onStateChange?: (state: { dirty: boolean; busy: boolean }) => void;
}) {
	const tr = useTranslate();
	const prefix = useId();
	const baseline = useRef({ revision: sheet.revision, content: copyContent(sheet.content) });
	const [content, setContent] = useState(() => copyContent(sheet.content));
	const [pitfalls, setPitfalls] = useState(() => sheet.content.pitfalls.join("\n"));
	const [pitfallsEdited, setPitfallsEdited] = useState(false);
	const [recovery, setRecovery] = useState<StudySheetDraft | null>(null);
	const [draftKept, setDraftKept] = useState<boolean | null>(null);
	const [errors, setErrors] = useState<Partial<Record<keyof StudySheetContent, string>>>({});
	const [failure, setFailure] = useState<unknown>();
	const [busy, setBusy] = useState(false);
	const submitting = useRef(false);
	const fields = useRef<Partial<Record<keyof StudySheetContent, HTMLInputElement | HTMLTextAreaElement | null>>>({});
	const assembled: StudySheetContent = { ...content, pitfalls: pitfallsEdited ? pitfalls.split(/\r?\n/).filter(value => value.trim() !== "") : content.pitfalls };
	const dirty = !sameSheetContent(assembled, baseline.current.content);
	const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
	useEffect(() => {
		const saved = readStudySheetDraft(sheet.id);
		if (saved && !sameSheetContent(saved.content, sheet.content)) setRecovery(saved);
		else if (saved) clearStudySheetDraft(sheet.id);
	}, [sheet.id]); // A fresher server revision must not replace an open editor.
	useEffect(() => { onStateChange?.({ dirty, busy }); }, [dirty, busy, onStateChange]);
	useEffect(() => {
		const warn = (event: BeforeUnloadEvent) => { if (dirtyRef.current) { event.preventDefault(); event.returnValue = ""; } };
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, []);
	const change = (next: StudySheetContent, nextPitfalls = next.pitfalls.join("\n")) => {
		setContent(next); setPitfalls(nextPitfalls); setFailure(undefined);
		// Synchronous writes only: a delayed timer or unmount must never
		// resurrect a private draft after the account guard cleared storage.
		setDraftKept(writeStudySheetDraft({ schemaVersion: 1, sheetId: sheet.id, baseRevision: baseline.current.revision, content: next }));
	};
	const submit = async () => {
		if (submitting.current || recovery || !dirty) return;
		const invalid = validateSheetDraft(assembled);
		setErrors(invalid); setFailure(undefined);
		const first = Object.keys(invalid)[0] as keyof StudySheetContent | undefined;
		if (first) { fields.current[first]?.focus(); return; }
		submitting.current = true; setBusy(true);
		try {
			await onSave(copyContent(assembled), baseline.current.revision);
			clearStudySheetDraft(sheet.id);
			baseline.current = { revision: sheet.revision, content: copyContent(assembled) };
			dirtyRef.current = false;
			onStateChange?.({ dirty: false, busy: false });
		} catch (error) {
			setFailure(error);
			if (error instanceof StudyRequestError && error.code === "invalid_input") {
				const invalid: Partial<Record<keyof StudySheetContent, string>> = {};
				for (const key of [...Object.keys(error.fields ?? {}), ...(error.field ? [error.field] : [])]) {
					const field = key.replace(/^content\./, "").split(".")[0] as keyof StudySheetContent;
					if (fieldOrder.includes(field as TextField) || field === "pitfalls") invalid[field] = "Check this field.";
				}
				setErrors(invalid);
				const first = Object.keys(invalid)[0] as keyof StudySheetContent | undefined;
				if (first) fields.current[first]?.focus();
			}
		}
		finally { submitting.current = false; setBusy(false); }
	};
	return <form noValidate onSubmit={event => { event.preventDefault(); void submit(); }} className="flex min-h-0 flex-col" data-testid="study-sheet-editor-form">
		{recovery && <div className="mb-5 rounded-md border border-border bg-background p-3 font-prose text-base leading-relaxed" role="status">
			<p>{tr("An unsaved draft is available in this browser tab.")}</p>
			{recovery.baseRevision !== sheet.revision && <p className="mt-2">{tr("The saved sheet changed after this draft. Restoring it keeps your text, without replacing the newer sheet.")}</p>}
			<div className="mt-3 flex flex-wrap gap-2">
				<StudyButton type="button" variant="outline" onClick={() => {
					baseline.current.revision = recovery.baseRevision;
					setContent(copyContent(recovery.content)); setPitfalls(recovery.content.pitfalls.join("\n")); setPitfallsEdited(false); setRecovery(null); setDraftKept(true);
				}}>{tr("Restore draft")}</StudyButton>
				<StudyButton type="button" variant="ghost" onClick={() => { clearStudySheetDraft(sheet.id); setRecovery(null); }}>{tr("Discard stored draft")}</StudyButton>
			</div>
		</div>}
		<fieldset disabled={busy || recovery !== null} className="min-w-0 space-y-5">
			{fieldOrder.map(field => <div key={field}>
				<label htmlFor={`${prefix}-${field}`} className="mb-2 block font-prose text-base font-semibold">{tr(fieldLabels[field])}</label>
				{field === "title" ? <Input type="text" id={`${prefix}-${field}`} ref={node => { fields.current[field] = node; }} value={content[field]} maxLength={STUDY_CONTENT_LIMITS[field]}
					onChange={event => change({ ...assembled, [field]: event.target.value }, pitfalls)} className="min-h-11 font-prose md:text-base" aria-invalid={!!errors[field]} aria-describedby={errors[field] ? `${prefix}-${field}-error` : undefined} />
					: <Textarea id={`${prefix}-${field}`} ref={node => { fields.current[field] = node; }} value={content[field]} rows={field === "method" || field === "workedExample" ? 7 : 3} maxLength={STUDY_CONTENT_LIMITS[field]}
						onChange={event => change({ ...assembled, [field]: event.target.value }, pitfalls)} className="resize-none font-prose leading-relaxed md:text-base" aria-invalid={!!errors[field]} aria-describedby={errors[field] ? `${prefix}-${field}-error` : undefined} />}
				{errors[field] && <p id={`${prefix}-${field}-error`} className="mt-1 text-sm text-destructive">{tr(errors[field])}</p>}
			</div>)}
			<div>
				<label htmlFor={`${prefix}-pitfalls`} className="mb-2 block font-prose text-base font-semibold">{tr("Common pitfalls")}</label>
				<Textarea id={`${prefix}-pitfalls`} ref={node => { fields.current.pitfalls = node; }} value={pitfalls} rows={4} onChange={event => {
					const text = event.target.value;
					setPitfallsEdited(true);
					change({ ...assembled, pitfalls: text.split(/\r?\n/).filter(value => value.trim() !== "") }, text);
				}} className="resize-none font-prose leading-relaxed md:text-base" aria-invalid={!!errors.pitfalls} aria-describedby={`${prefix}-pitfalls-help${errors.pitfalls ? ` ${prefix}-pitfalls-error` : ""}`} />
				<p id={`${prefix}-pitfalls-help`} className="mt-1 text-sm text-muted-foreground">{tr("Optional. Write one pitfall per line.")}</p>
				{errors.pitfalls && <p id={`${prefix}-pitfalls-error`} className="mt-1 text-sm text-destructive">{tr(errors.pitfalls)}</p>}
			</div>
		</fieldset>
		<div className="mt-5 min-h-8 font-prose text-sm" aria-live="polite">
			{busy ? <p role="status">{tr("Saving changes…")}</p> : failure ? <div role="alert"><p>{tr(studyErrorMessage(failure))}</p>{onReload && <StudyButton type="button" variant="outline" className="mt-2" onClick={onReload}>{tr("Load latest version")}</StudyButton>}</div>
				: dirty && <p className="text-muted-foreground">{tr(draftKept ? "Draft kept in this browser tab. Save changes to update the sheet." : "This draft is only kept while the editor stays open. Save or copy it before leaving.")}</p>}
		</div>
		<div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-border pt-4">
			<StudyButton type="button" variant="ghost" disabled={busy} onClick={onCancel}>{tr("Cancel")}</StudyButton>
			<StudyButton type="submit" className="min-w-32" disabled={busy || recovery !== null || !dirty} aria-busy={busy}>{tr("Save changes")}</StudyButton>
		</div>
	</form>;
}

export function SheetEditorDialog({ sheet, onSave, onClose, onReload }: {
	sheet: StudySheet; onSave: (content: StudySheetContent, expectedRevision: number) => Promise<void>;
	onClose: () => void; onReload: () => void;
}) {
	const tr = useTranslate();
	const [formState, setFormState] = useState({ dirty: false, busy: false });
	const [discard, setDiscard] = useState<"close" | "reload" | null>(null);
	const keepEditing = useRef<HTMLButtonElement>(null);
	const stateChanged = useCallback((state: { dirty: boolean; busy: boolean }) => setFormState(state), []);
	const close = (action: "close" | "reload") => {
		if (formState.busy) return "blocked" as const;
		if (formState.dirty) { setDiscard(action); return "handled-without-close" as const; }
		if (action === "reload") onReload(); else onClose();
		return "closed" as const;
	};
	return <HostDialog open onClose={() => close("close")} aria-label={tr("Edit practical sheet")}
		backdropProps={{ className: "fixed inset-0 flex h-[var(--lh-mobile-height,100dvh)] items-center justify-center bg-black/40 p-3 sm:p-6" }}
		frame={<div className="max-h-[calc(var(--lh-mobile-height,100dvh)-1.5rem)] w-full max-w-3xl overflow-y-auto rounded-xl border border-border bg-card p-4 shadow-xl sm:p-6" />}>
		<h2 className="mb-5 font-title text-2xl">{tr("Edit practical sheet")}</h2>
		<SheetEditorForm sheet={sheet} onSave={onSave} onCancel={() => close("close")} onReload={() => close("reload")} onStateChange={stateChanged} />
		<HostDialog open={discard !== null} onClose={() => { setDiscard(null); return "closed"; }} aria-label={tr("Discard unsaved changes?")} initialFocusRef={keepEditing}
			backdropProps={{ className: "fixed inset-0 flex h-[var(--lh-mobile-height,100dvh)] items-center justify-center bg-black/50 p-4" }}
			frame={<div className="max-h-[calc(var(--lh-mobile-height,100dvh)-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-border bg-card p-5 shadow-xl" />}>
			<h3 className="font-prose text-lg font-semibold">{tr("Discard unsaved changes?")}</h3>
			<p className="mt-2 font-prose text-base leading-relaxed">{tr("Your draft will be removed. The saved sheet will stay unchanged.")}</p>
			<div className="mt-5 flex flex-wrap justify-end gap-2">
				<StudyButton ref={keepEditing} type="button" variant="outline" onClick={() => setDiscard(null)}>{tr("Keep editing")}</StudyButton>
				<StudyButton type="button" variant="destructive" onClick={() => { clearStudySheetDraft(sheet.id); if (discard === "reload") onReload(); else onClose(); }}>{tr("Discard changes")}</StudyButton>
			</div>
		</HostDialog>
	</HostDialog>;
}
