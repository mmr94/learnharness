"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslate } from "@/components/i18n";
import { useNotifyHub } from "@/components/server-events";
import { HostDialog } from "@/components/host-dialog";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button } from "@/components/ui/button";
import { SettingsGroup, SettingsRow, Toggle } from "./controls";
import { studyRequest, StudyRequestError } from "@/lib/study-client";
import type { ModelsSettings } from "@/src/core";

const LOAD_ERROR = "Practical sheet settings could not be loaded. Retry when connected.";
const SAVE_ERROR = "The change could not be confirmed. Reload the saved setting before trying again.";
const CONFLICT_ERROR = "This setting changed in another window. Reload it before trying again.";

type Preference = { revision: number; enabled: boolean };
function parsePreference(value: unknown, micro: boolean): Preference {
	if (!value || typeof value !== "object") throw new Error("Missing study preference");
	const fields = value as Record<string, unknown>;
	const enabled = micro ? fields.enabled : fields.automaticGeneration;
	const revision = fields.revision;
	if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 || typeof enabled !== "boolean") {
		throw new Error("Invalid study preference");
	}
	return { revision, enabled };
}

/** This setting does not connect a provider or grant subscription consent.
 * An uncertain write must be read back before another toggle is offered. */
export function StudyGenerationSettings({ kind = "sheets", models, onOpenModels, onOpenProviders, request = studyRequest }: {
	kind?: "sheets" | "micro";
	models?: ModelsSettings;
	onOpenModels?: () => void;
	onOpenProviders?: () => void;
	/** Test seam only; production uses the shared same-origin transport. */
	request?: typeof studyRequest;
}) {
	const tr = useTranslate();
	const hub = useNotifyHub();
	const micro = kind === "micro";
	const endpoint = micro ? "/micro-preferences" : "/preferences";
	const [preferences, setPreferences] = useState<Preference | null>(null);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [needsReload, setNeedsReload] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);
	const [confirm, setConfirm] = useState(false);
	const canonical = useRef<Preference | null>(null);
	const live = useRef(false);
	const busy = useRef(false);
	const sequence = useRef(0);
	const read = useRef<AbortController | null>(null);
	const write = useRef<AbortController | null>(null);
	const refreshAfterWrite = useRef(false);
	const cancel = useRef<HTMLButtonElement>(null);
	const titleId = useId();
	const descriptionId = useId();
	const model = models?.cheap?.model;

	const load = useCallback(async (foreground = false) => {
		if (busy.current) { refreshAfterWrite.current = true; return; }
		read.current?.abort();
		const controller = new AbortController();
		read.current = controller;
		const ticket = ++sequence.current;
		setLoading(foreground || canonical.current === null);
		try {
			const result = parsePreference(await request(endpoint, { signal: controller.signal }), micro);
			if (!live.current || controller.signal.aborted || ticket !== sequence.current) return;
			canonical.current = result;
			setPreferences(result);
			setNeedsReload(false);
			setError(null);
			if (result.enabled) setConfirm(false);
		} catch {
			if (live.current && !controller.signal.aborted && ticket === sequence.current) {
				setNeedsReload(true);
				setError(micro ? "Automatic review settings could not be loaded. Retry when connected." : LOAD_ERROR);
			}
		} finally {
			if (live.current && ticket === sequence.current) setLoading(false);
		}
	}, [request, micro, endpoint]);

	useEffect(() => {
		live.current = true;
		void load(true);
		return () => {
			live.current = false;
			sequence.current++;
			read.current?.abort();
			write.current?.abort();
		};
	}, [load]);
	useEffect(() => {
		if (!hub) return;
		const offEvent = hub.subscribe("study-changed", event => { if (!event.area || event.area === "preferences") void load(); });
		const offResync = hub.onResync(() => { void load(); });
		return () => { offEvent(); offResync(); };
	}, [hub, load]);

	const save = async (enabled: boolean) => {
		if (busy.current || needsReload || !canonical.current) return;
		busy.current = true;
		sequence.current++;
		read.current?.abort();
		const controller = new AbortController();
		write.current = controller;
		setLoading(false);
		setSaving(true);
		setSaved(false);
		setError(null);
		try {
			const result = parsePreference(await request(endpoint, {
				method: micro ? "PUT" : "PATCH", signal: controller.signal,
				body: { expectedRevision: canonical.current.revision, ...(micro ? { enabled } : { automaticGeneration: enabled }) },
			}), micro);
			if (result.enabled !== enabled) throw new Error("Unconfirmed study preference");
			if (!live.current || controller.signal.aborted) return;
			canonical.current = result;
			setPreferences(result);
			setNeedsReload(false);
			setSaved(true);
			setConfirm(false);
		} catch (reason) {
			if (!live.current || controller.signal.aborted) return;
			setNeedsReload(true);
			setError(reason instanceof StudyRequestError && reason.status === 409 ? CONFLICT_ERROR : SAVE_ERROR);
			setConfirm(false);
		} finally {
			busy.current = false;
			if (live.current) {
				setSaving(false);
				if (refreshAfterWrite.current) {
					refreshAfterWrite.current = false;
					void load();
				}
			}
		}
	};

	const loadingLabel = micro ? tr("Loading review settings…") : tr("Loading practical sheet settings…");
	return <SettingsGroup label={micro ? "Flashcards" : "Practical sheets"} testid={micro ? "micro-review-settings" : "study-generation-settings"}>
		<SettingsRow label={micro ? "Prepare my reviews automatically" : "Create practical sheets automatically"}
			hint={micro ? tr("After a pause, AI prepares cards and exercises from new lessons and practice, including corrected mistakes. You can edit or remove cards in Flashcards.") : tr("Create a sheet when a confirmed checkpoint is ready. This does not mark a skill as mastered.")}
			testid={micro ? "micro-review-row" : "study-generation-row"}>
			<Toggle label={micro ? "Prepare my reviews automatically" : "Automatic practical sheets"} touchTarget checked={preferences?.enabled ?? false}
				disabled={loading || saving || needsReload || preferences === null}
				onChange={next => { setSaved(false); if (next) setConfirm(true); else void save(false); }} />
		</SettingsRow>
		{!micro && <><p className="font-prose text-sm leading-relaxed text-muted-foreground">
			{tr("Uses your Economical model and may consume its quota or incur provider charges. Subscription background-use consent is still required.")}
		</p>
		{model ? <p className="break-words text-xs text-muted-foreground">
			{tr("Configured Economical model: {provider} / {model}", { provider: model.provider, model: model.id })}
		</p> : <p className="font-prose text-sm leading-relaxed text-muted-foreground">
			{tr("No Economical model is configured. Generation stays blocked without calling AI until a model and its provider are ready. Earlier requests require an explicit retry.")}
		</p>}
		<div className="flex flex-wrap gap-2">
			{onOpenModels && <Button type="button" variant="outline" className="min-h-11 cursor-pointer" onClick={onOpenModels}>{tr("Choose models")}</Button>}
			{onOpenProviders && <Button type="button" variant="ghost" className="min-h-11 cursor-pointer" onClick={onOpenProviders}>{tr("Provider permissions")}</Button>}
		</div></>}
		<div className="min-h-6 font-prose text-sm" aria-live="polite" aria-atomic="true">
			{loading ? <span className="inline-flex items-center gap-2 text-muted-foreground"><BrailleSpinner label={loadingLabel} />{loadingLabel}</span>
				: saving ? <span className="text-muted-foreground">{tr("Saving…")}</span>
					: saved ? <span>{tr("Saved")}</span> : null}
		</div>
		{error && <div className="space-y-2">
			<p role="alert" className="font-prose text-sm leading-relaxed text-destructive">{tr(error)}</p>
			<Button type="button" variant="outline" disabled={loading || saving} className="min-h-11 cursor-pointer" onClick={() => { setSaved(false); void load(true); }}>{tr("Reload saved setting")}</Button>
		</div>}
		<HostDialog open={confirm} initialFocusRef={cancel} aria-labelledby={titleId} aria-describedby={descriptionId}
			onClose={() => { if (busy.current) return "blocked"; setConfirm(false); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm", "data-testid": micro ? "micro-review-confirmation" : "study-generation-confirmation" }}
			frame={<div className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-5 shadow-lg" />}>
			<h2 id={titleId} className="font-title text-xl text-card-foreground">{micro ? tr("Prepare my reviews automatically?") : tr("Enable automatic practical sheets?")}</h2>
			<p id={descriptionId} className="mt-3 font-prose text-base leading-relaxed text-muted-foreground">{micro
				? tr("Your Economical model will analyze new exchanges in the background, create cards, and prepare and check exercises. When you submit a written answer, it may also be sent to this model for grading. Each call may use your plan quota or incur provider charges.")
				: tr("New confirmed checkpoints can start a generation with your configured Economical model. Provider charges or plan limits may apply. Existing sheets and learning history are kept.")}</p>
			<p className="mt-3 font-prose text-sm leading-relaxed text-muted-foreground">{tr("This setting does not connect an AI provider or grant subscription background-use consent.")}</p>
			<div className="mt-5 flex flex-wrap justify-end gap-2">
				<Button ref={cancel} type="button" variant="ghost" disabled={saving} className="min-h-11 cursor-pointer" onClick={() => setConfirm(false)}>{tr("Cancel")}</Button>
				<Button type="button" disabled={saving} aria-busy={saving} className="relative min-h-11 cursor-pointer" onClick={() => { void save(true); }}>
					<span className={saving ? "invisible" : undefined}>{micro ? tr("Enable automatic reviews") : tr("Enable automatic sheets")}</span>
					{saving && <span className="absolute inset-0 flex items-center justify-center">{tr("Saving…")}</span>}
				</Button>
			</div>
		</HostDialog>
	</SettingsGroup>;
}
