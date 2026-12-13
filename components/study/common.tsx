"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ArrowLeft, RotateCw } from "lucide-react";
import { useLocale, useTranslate } from "@/components/i18n";
import { useNotifyHub } from "@/components/server-events";
import { TopBar } from "@/components/top-bar";
import { MobileOptions } from "@/components/mobile-options";
import { useSidebar } from "@/components/sidebar";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button, buttonVariants } from "@/components/ui/button";
import { studyRequest, StudyRequestError } from "@/lib/study-client";
import { cn } from "@/lib/utils";
import type { StudyGenerationState } from "@/src/core";

export type StudyRequester = typeof studyRequest;

export function StudyButton({ className, ...props }: ComponentProps<typeof Button>) {
	return <Button className={cn("min-h-11 cursor-pointer whitespace-normal disabled:cursor-default", className)} {...props} />;
}

export function StudyLink({ children, className, variant = "outline", ...props }: ComponentProps<typeof Link> & { variant?: "outline" | "ghost" }) {
	return <Link className={cn(buttonVariants({ variant }), "min-h-11 cursor-pointer whitespace-normal text-center", className)} {...props}>{children}</Link>;
}

/** Keep long sheet titles in the scrollable body. On mobile the shorter
 * section names share the top bar with the secondary controls. */
export function StudyShell({ title, children, back = false, backHref = "/study", actions }: { title: string; children: ReactNode; back?: boolean; backHref?: string; actions?: ReactNode }) {
	const tr = useTranslate();
	const { mobile } = useSidebar();
	return <div className={cn("flex h-full min-h-0 min-w-0 flex-col", mobile && "[container-type:size]")}>
		<title>{`${title} — LearnHarness`}</title>
		<TopBar>
			{back && <StudyLink href={backHref} variant="ghost" className={cn("h-auto min-w-0 shrink", mobile && "font-prose px-1 text-base")}><ArrowLeft aria-hidden="true" className="size-4" />{tr("Practical sheets")}</StudyLink>}
			{mobile && !back ? <h1 className="min-w-0 flex-1 font-prose text-xl font-semibold leading-tight">{title}</h1> : <div className="min-w-0 flex-1" />}
			{mobile ? actions && <MobileOptions testId="study-options">{actions}</MobileOptions> :
				<StudyLink href="/review" className="h-auto min-w-0 shrink">{tr("Quick review")}</StudyLink>}
		</TopBar>
		<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
			<div className={cn("mx-auto w-full max-w-5xl px-4 pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-6", mobile ? "pt-3 font-prose" : "pt-6")}>
				{(!mobile || back) && <div className="mb-6 flex min-w-0 flex-wrap items-start justify-between gap-4">
					<h1 className={mobile ? "min-w-0 text-xl font-semibold [overflow-wrap:anywhere]" : "min-w-0 break-words font-title text-3xl tracking-tight sm:text-4xl"}>{title}</h1>
					{!mobile && actions && <div className="flex flex-wrap gap-2">{actions}</div>}
				</div>}
				{children}
			</div>
		</div>
	</div>;
}

export function StudyLoading({ message = "Loading practical sheets…" }: { message?: string }) {
	const tr = useTranslate();
	return <div className="flex min-h-24 items-center gap-3 py-5 text-sm text-muted-foreground"><BrailleSpinner label={message} /><span>{tr(message)}</span></div>;
}

export function studyErrorMessage(error: unknown): string {
	if (error instanceof StudyRequestError) {
		if (error.code === "generation_unavailable") return "The checkpoint was confirmed, but its practical sheet could not be queued. Retry sheet generation from this checkpoint.";
		if (["conflict", "source_stale", "source_changed", "sheet_changed", "manual_edit"].includes(error.code)) return "This material changed. Your draft is kept; load the latest version before saving again.";
		if (["models_not_configured", "model_unavailable", "model_not_configured", "missing_model", "missing_credentials"].includes(error.code)) return "Connect an AI provider in Settings before creating a practical sheet.";
		if (["consent_required", "background_consent_required", "automation_disabled"].includes(error.code)) return "Review your AI connection and automatic generation settings before continuing.";
		if (["not_found", "source_missing"].includes(error.code) || error.status === 404) return "This material is no longer available. Return to the lesson or the practical sheets library.";
		if (error.status === 401 || error.code === "auth_required") return "Your session has ended. Sign in again to continue.";
		if (error.status === 403) return "This action is not available for this session.";
		if (error.uncertain) return "The connection was interrupted. Check the saved result before starting this action again.";
		if (error.code === "invalid_input") return "Check the highlighted fields and try again.";
	}
	return "The study service could not be reached. Your work is kept; try again when connected.";
}

export function StudyFailure({ error, onRetry, children }: { error: unknown; onRetry?: () => void; children?: ReactNode }) {
	const tr = useTranslate();
	return <div role="alert" className="my-3 rounded-md border border-border bg-card px-4 py-3 font-prose text-base leading-relaxed">
		<p>{tr(studyErrorMessage(error))}</p>
		{children}
		{onRetry && <StudyButton variant="outline" className="mt-3" onClick={onRetry}><RotateCw aria-hidden="true" className="size-4" />{tr("Try again")}</StudyButton>}
	</div>;
}

/** Reads are cancellable and guarded by identity even if a transport ignores
 * AbortSignal. A delayed answer for an old query cannot replace the new list. */
export function useStudyResource<T>(path: string | null, request: StudyRequester = studyRequest) {
	const [state, setState] = useState<{ path: string | null; data?: T; error?: unknown; loading: boolean }>({ path, loading: path !== null });
	const [revision, setRevision] = useState(0);
	const generation = useRef(0);
	const pathRef = useRef(path);
	pathRef.current = path;
	const refresh = useCallback(() => setRevision(value => value + 1), []);
	const replace = useCallback((data: T) => { if (pathRef.current === path) setState({ path, data, loading: false }); }, [path]);
	useEffect(() => {
		const current = ++generation.current;
		if (path === null) { setState({ path, loading: false }); return; }
		const controller = new AbortController();
		setState(previous => ({ path, data: previous.path === path ? previous.data : undefined, loading: true }));
		void request<T>(path, { signal: controller.signal }).then(data => {
			if (!controller.signal.aborted && generation.current === current) setState({ path, data, loading: false });
		}, error => {
			if (!controller.signal.aborted && generation.current === current) setState(previous => ({ path, data: previous.path === path ? previous.data : undefined, error, loading: false }));
		});
		return () => controller.abort();
	}, [path, request, revision]);
	return { data: state.path === path ? state.data : undefined, error: state.path === path ? state.error : undefined, loading: state.path !== path || state.loading, refresh, replace };
}

/** Reuse the one window event channel. Fixtures can render these surfaces
 * without a channel; they never create their own EventSource or poll timer. */
export function useStudyUpdates(refresh: () => void) {
	const hub = useNotifyHub();
	const latest = useRef(refresh);
	latest.current = refresh;
	useEffect(() => {
		if (!hub) return;
		const update = () => latest.current();
		const off = hub.subscribe("study-changed", update);
		const offResync = hub.onResync(update);
		return () => { off(); offResync(); };
	}, [hub]);
}

export function useStudyDate() {
	const { locale } = useLocale();
	return useCallback((value: string) => {
		const date = new Date(value);
		return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date) : "—";
	}, [locale]);
}

export const generationLabels: Record<StudyGenerationState, string> = {
	blocked: "Needs setup", queued: "Queued", running: "Creating the sheet…", ready: "Ready",
	failed: "Could not create the sheet", cancelled: "Cancelled", interrupted: "Interrupted",
};

export function newStudyRequestId() { return crypto.randomUUID(); }

export function studyListHref(query: { search?: string; chatId?: string; archived?: boolean; offset?: number; tab?: "sheets" | "checkpoints" }) {
	const params = new URLSearchParams();
	if (query.search) params.set("search", query.search);
	if (query.chatId) params.set("chatId", query.chatId);
	if (query.archived) params.set("archived", "true");
	if (query.offset) params.set("offset", String(query.offset));
	if (query.tab === "checkpoints") params.set("tab", "checkpoints");
	return `/study${params.size ? `?${params}` : ""}`;
}
