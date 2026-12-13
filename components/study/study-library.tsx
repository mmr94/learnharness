"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, X } from "lucide-react";
import { useLocale, useTranslate } from "@/components/i18n";
import { useSettingsDialog } from "@/components/settings/settings-context";
import { Input } from "@/components/ui/input";
import { useSidebar } from "@/components/sidebar";
import { cn } from "@/lib/utils";
import { studyRequest, StudyRequestError } from "@/lib/study-client";
import type { StudyCheckpoint, StudyCheckpointConfirmation, StudyGeneration, StudyPage, StudySheet } from "@/src/core";
import { GenerationAction, GenerationStatus } from "./generation-actions";
import { StudyButton, StudyFailure, StudyLink, StudyLoading, StudyShell, studyListHref, useStudyDate, useStudyResource, useStudyUpdates, type StudyRequester } from "./common";
import type { StudyLibraryQuery } from "./library-query";

const PAGE_SIZE = 20;
type Lesson = { id: string; title: string };

function listPath(resource: string, query: StudyLibraryQuery) {
	const params = new URLSearchParams({ offset: String(query.offset), limit: String(PAGE_SIZE) });
	if (query.search) params.set("search", query.search);
	if (query.chatId) params.set("chatId", query.chatId);
	if (resource === "sheets") params.set("archived", String(query.archived));
	return `${resource}?${params}`;
}

export function StudyLibraryScreen({ initialQuery }: { initialQuery: StudyLibraryQuery }) {
	const router = useRouter();
	return <StudyLibrary initialQuery={initialQuery} onNavigate={(href, replace) => replace ? router.replace(href, { scroll: false }) : router.push(href, { scroll: false })} />;
}

export function StudyLibrary({ initialQuery, request = studyRequest, onNavigate, lessons: injectedLessons }: {
	initialQuery: StudyLibraryQuery;
	request?: StudyRequester;
	onNavigate?: (href: string, replace: boolean) => void;
	/** Native lesson summaries, injectable without reading a personal profile. */
	lessons?: Lesson[];
}) {
	const tr = useTranslate();
	const { locale } = useLocale();
	const { mobile, toggle } = useSidebar();
	const date = useStudyDate();
	const number = (value: number) => new Intl.NumberFormat(locale).format(value);
	const { open: openSettings } = useSettingsDialog();
	const [query, setQuery] = useState(initialQuery);
	const [search, setSearch] = useState(initialQuery.search);
	const [composing, setComposing] = useState(false);
	const searchInput = useRef<HTMLInputElement>(null);
	const [lessons, setLessons] = useState<Lesson[]>(injectedLessons ?? []);
	const [lessonFailure, setLessonFailure] = useState(false);
	const sheets = useStudyResource<StudyPage<StudySheet>>(query.tab === "sheets" ? listPath("sheets", query) : null, request);
	const checkpoints = useStudyResource<StudyPage<StudyCheckpoint>>(query.tab === "checkpoints" ? listPath("checkpoints", query) : null, request);
	const generations = useStudyResource<StudyPage<StudyGeneration>>("generations?offset=0&limit=50", request);
	const refresh = useCallback(() => { sheets.refresh(); checkpoints.refresh(); generations.refresh(); }, [sheets.refresh, checkpoints.refresh, generations.refresh]);
	useStudyUpdates(refresh);
	useEffect(() => { setQuery(initialQuery); setSearch(initialQuery.search); }, [initialQuery.search, initialQuery.chatId, initialQuery.archived, initialQuery.offset, initialQuery.tab]);
	useEffect(() => {
		if (injectedLessons) { setLessons(injectedLessons); return; }
		const controller = new AbortController();
		void fetch("/api/chats", { signal: controller.signal, cache: "no-store", credentials: "same-origin" }).then(async response => {
			if (!response.ok) throw new Error("Lesson summaries unavailable");
			const value = await response.json() as { chats?: unknown };
			if (!Array.isArray(value.chats)) throw new Error("Invalid lesson summaries");
			const next = value.chats.filter((item): item is Lesson => !!item && typeof item === "object" && typeof item.id === "string" && typeof item.title === "string");
			if (!controller.signal.aborted) { setLessons(next); setLessonFailure(false); }
		}).catch(() => { if (!controller.signal.aborted) setLessonFailure(true); });
		return () => controller.abort();
	}, [injectedLessons]);
	const navigate = useCallback((next: StudyLibraryQuery, replace = false) => {
		setQuery(next); onNavigate?.(studyListHref(next), replace);
	}, [onNavigate]);
	useEffect(() => {
		if (composing || search === query.search) return;
		const timer = setTimeout(() => navigate({ ...query, search, offset: 0 }, true), 300);
		return () => clearTimeout(timer);
	}, [search, composing, query, navigate]);
	const active = query.tab === "sheets" ? sheets : checkpoints;
	useEffect(() => {
		if (!active.data || query.offset === 0 || query.offset < active.data.total) return;
		const offset = active.data.total ? Math.floor((active.data.total - 1) / PAGE_SIZE) * PAGE_SIZE : 0;
		navigate({ ...query, offset }, true);
	}, [active.data, query, navigate]);
	const latestGeneration = (checkpointId: string) => generations.data?.items.find(item => item.checkpointId === checkpointId);
	const total = active.data?.total ?? 0;
	const itemCount = active.data?.items.length ?? 0;
	const singleMobilePage = mobile && total <= PAGE_SIZE;
	const counter = total > 0 && <p className={cn("font-prose text-sm text-muted-foreground", singleMobilePage && "mt-3")}>
		{tr("Showing {first}–{last} of {total}", { first: number(query.offset + 1), last: number(Math.min(query.offset + itemCount, total)), total: number(total) })}
	</p>;
	const filtered = Boolean(search || query.chatId || (query.tab === "sheets" && query.archived));
	const sortedLessons = [...lessons].sort((left, right) => new Intl.Collator(locale).compare(left.title, right.title));
	const description = <p className="mb-5 max-w-3xl font-prose text-base leading-relaxed text-muted-foreground">{tr("Keep the method, worked example and common pitfalls from each lesson step, then practise recalling them.")}</p>;
	const views = <nav aria-label={tr("Study views")} className={cn("flex border-b border-border", mobile ? "flex-col gap-1 pb-2" : "mb-5 flex-wrap gap-2 pb-3")}>
		{(["sheets", "checkpoints"] as const).map(tab => <StudyButton key={tab} className={mobile ? "h-auto justify-start text-base" : undefined} variant={query.tab === tab ? "secondary" : "ghost"} aria-current={query.tab === tab ? "page" : undefined}
			onClick={() => navigate({ ...query, tab, offset: 0 })}>{tr(tab === "sheets" ? "Practical sheets" : "Step checkpoints")}</StudyButton>)}
	</nav>;
	const filters = <>
		<div className={mobile ? "min-w-0" : "min-w-0 flex-1 basis-52 sm:max-w-80"}>
			<label htmlFor="study-lesson" className="mb-2 block text-xs text-muted-foreground">{tr("Lesson")}</label>
			<select id="study-lesson" value={query.chatId} onChange={event => navigate({ ...query, chatId: event.target.value, offset: 0 })} className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 font-prose text-base text-foreground">
				<option value="">{tr("All lessons")}</option>
				{query.chatId && !lessons.some(lesson => lesson.id === query.chatId) && <option value={query.chatId}>{tr("Selected lesson")}</option>}
				{sortedLessons.map(lesson => <option key={lesson.id} value={lesson.id}>{lesson.title}</option>)}
			</select>
		</div>
		{query.tab === "sheets" && <label className="flex min-h-11 cursor-pointer items-center gap-3 font-prose text-base"><input type="checkbox" checked={query.archived} onChange={event => navigate({ ...query, archived: event.target.checked, offset: 0 })} className="size-4 accent-current" />{tr("Archived sheets")}</label>}
	</>;
	const hasLessonFilter = query.chatId || (query.tab === "sheets" && query.archived);
	const configure = <StudyButton className={mobile ? "h-auto text-base" : "mt-2"} variant="ghost" onClick={() => openSettings("general", "study-generation")}>{tr("Configure automatic sheets")}</StudyButton>;
	return <StudyShell title={tr(mobile && query.tab === "checkpoints" ? "Step checkpoints" : "Practical sheets")}
		actions={mobile && <>
			{views}
			<div role="group" aria-label={tr("Sheet filters")} className="space-y-1 border-b border-border p-2">{filters}</div>
			{configure}
		</>}>
		{!mobile && <>{description}{views}</>}
		<div className={mobile ? "mb-3" : "mb-6 flex flex-wrap items-end gap-4"}>
			<form noValidate className="min-w-0 flex-1 basis-64" onSubmit={event => { event.preventDefault(); if (!composing) navigate({ ...query, search, offset: 0 }, true); }}>
				<label htmlFor="study-search" className={mobile ? "sr-only" : "mb-2 block text-xs text-muted-foreground"}>{tr("Search practical sheets")}</label>
				<div className="relative">
					<Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground" />
					<Input ref={searchInput} id="study-search" type="search" value={search} placeholder={tr(mobile ? "Search…" : "Search titles and content…")} className={cn("min-h-11 pl-9 pr-12 font-prose md:text-base", mobile && "rounded-xl bg-muted/50")}
						onChange={event => setSearch(event.target.value)} onCompositionStart={() => setComposing(true)} onCompositionEnd={event => { setComposing(false); setSearch(event.currentTarget.value); }} />
					{search !== "" && <StudyButton type="button" variant="ghost" className="absolute right-0 top-0 w-11 px-0" aria-label={tr("Clear search")} onClick={() => { setSearch(""); navigate({ ...query, search: "", offset: 0 }, true); searchInput.current?.focus(); }}><X aria-hidden="true" className="size-4" /></StudyButton>}
				</div>
			</form>
			{!mobile ? filters : hasLessonFilter && <button type="button" className="mt-1 flex min-h-11 max-w-full items-center gap-2 rounded-xl bg-accent px-3 text-sm"
				onClick={() => navigate({ ...query, chatId: "", archived: false, offset: 0 })}>
				<span className="sr-only">{tr("Reset filters")} </span>
				<span className="truncate">{[query.tab === "sheets" && query.archived && tr("Archived sheets"), query.chatId && (lessons.find(item => item.id === query.chatId)?.title || tr("Selected lesson"))].filter(Boolean).join(" · ")}</span>
				<X aria-hidden="true" className="size-4 shrink-0" />
			</button>}
		</div>
		{lessonFailure && <p className="mb-4 font-prose text-sm text-muted-foreground">{tr("Lesson filters could not be refreshed. Your current selection is kept.")}</p>}
		{Boolean(active.error) && <StudyFailure error={active.error} onRetry={active.refresh} />}
		{active.loading && !active.data ? <StudyLoading /> : <div aria-busy={active.loading} className={mobile ? undefined : "min-h-48"}>
			{active.loading && <p role="status" className="mb-3 text-xs text-muted-foreground">{tr("Refreshing practical sheets…")}</p>}
			{active.data && itemCount === 0 && <div className="rounded-lg border border-border px-5 py-8 font-prose">
				<h2 className="text-lg font-semibold">{tr(filtered ? "No matching material" : query.tab === "sheets" ? "Your practical sheets start with a lesson" : "No steps to confirm yet")}</h2>
				<p className="mt-2 max-w-2xl text-base leading-relaxed text-muted-foreground">{tr(filtered ? "Change your filters to see other sheets and lesson steps." : "Open a lesson, work through a step, then confirm its checkpoint to create a practical sheet.")}</p>
				<div className="mt-4 flex flex-wrap gap-2">
					{filtered ? <StudyButton variant="outline" onClick={() => { setSearch(""); navigate({ ...query, search: "", chatId: "", archived: false, offset: 0 }); }}>{tr("Reset filters")}</StudyButton> : mobile ? <StudyButton variant="outline" onClick={toggle}>{tr("Open a lesson")}</StudyButton> : <StudyLink href="/">{tr("Open a lesson")}</StudyLink>}
				</div>
			</div>}
			{query.tab === "sheets" && <ul className="divide-y divide-border" data-testid="study-sheets-list">
				{sheets.data?.items.map(sheet => <li key={sheet.id} className={mobile ? "py-3 first:pt-0 last:pb-0" : "py-5 first:pt-0"}>
					<h2 className={mobile ? "text-base font-semibold leading-snug [overflow-wrap:anywhere]" : "break-words font-title text-2xl"}><Link href={`/study/${encodeURIComponent(sheet.id)}?returnTo=${encodeURIComponent(studyListHref(query))}`} className={cn("underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring", mobile && "flex min-h-11 items-center")}>{sheet.content.title}</Link></h2>
					<p className={cn("max-w-3xl whitespace-pre-wrap break-words font-prose text-muted-foreground", mobile ? "mt-1 line-clamp-2 text-sm" : "mt-2 line-clamp-3 text-base leading-relaxed")}>{sheet.content.objective}</p>
					<div className={cn("flex flex-wrap items-center text-muted-foreground", mobile ? "mt-1 gap-x-3 text-sm" : "mt-3 gap-x-4 gap-y-2 text-xs")}>
						<span>{tr("Version {value0}", { value0: sheet.version })}</span><time dateTime={sheet.updatedAt}>{date(sheet.updatedAt)}</time>
						<Link href={`/chat/${encodeURIComponent(sheet.chatId)}`} className={cn("inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground", mobile && "ml-auto text-base font-medium text-foreground")}>{tr("Return to lesson")}</Link>
						{sheet.archivedAt && <span>{tr("Archived")}</span>}
					</div>
				</li>)}
			</ul>}
			{query.tab === "checkpoints" && <ul className="space-y-4" data-testid="study-checkpoints-list">
				{checkpoints.data?.items.map(checkpoint => <li key={checkpoint.id}><CheckpointCard checkpoint={checkpoint} generation={latestGeneration(checkpoint.id)} request={request} onChanged={refresh} /></li>)}
			</ul>}
		</div>}
		{counter && (singleMobilePage ? counter : <nav aria-label={tr("Practical sheet pages")} className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
			{counter}
			<div className="flex gap-2"><StudyButton variant="outline" disabled={query.offset === 0 || active.loading} onClick={() => navigate({ ...query, offset: Math.max(0, query.offset - PAGE_SIZE) })}>{tr("Previous")}</StudyButton><StudyButton variant="outline" disabled={query.offset + itemCount >= total || active.loading} onClick={() => navigate({ ...query, offset: query.offset + PAGE_SIZE })}>{tr("Next")}</StudyButton></div>
		</nav>)}
		<div className={cn("border-t border-border font-prose text-sm leading-relaxed text-muted-foreground", mobile ? "mt-4 pt-4" : "mt-8 pt-5")}>
			{mobile && description}
			<p>{tr("Automatic creation is optional and uses your own AI connection. Existing review cards can be practised without an AI request.")}</p>
			{!mobile && configure}
		</div>
	</StudyShell>;
}

function CheckpointCard({ checkpoint, generation, request, onChanged }: { checkpoint: StudyCheckpoint; generation?: StudyGeneration; request: StudyRequester; onChanged: () => void }) {
	const tr = useTranslate();
	const date = useStudyDate();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const pending = useRef(false);
	return <article className="min-w-0 rounded-lg border border-border px-4 py-4">
		<h2 className="break-words font-prose text-lg font-semibold">{checkpoint.source.nodeTitle}</h2>
		<div className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground"><span>{tr(checkpoint.status === "confirmed" ? "Step confirmed" : "Your confirmation is needed")}</span><time dateTime={checkpoint.proposedAt}>{date(checkpoint.proposedAt)}</time></div>
		<p className="mt-3 font-prose text-sm leading-relaxed text-muted-foreground">{tr("A checkpoint records a lesson step and its sources. It does not certify mastery.")}</p>
		<div className="mt-3 flex flex-wrap gap-2">
			{checkpoint.status === "proposed" ? <StudyButton variant="outline" disabled={busy} aria-busy={busy} onClick={() => {
				if (pending.current) return;
				pending.current = true; setBusy(true); setError(undefined);
				void request<StudyCheckpointConfirmation>(`checkpoints/${encodeURIComponent(checkpoint.id)}/confirm`, { method: "POST", body: { expectedRevision: checkpoint.revision } }).then(confirmed => {
					if (confirmed.generationProblem) setError(new StudyRequestError(confirmed.generationProblem.code, confirmed.generationProblem.message));
					onChanged();
				}, setError).finally(() => { pending.current = false; setBusy(false); });
			}}>{tr("Confirm step")}</StudyButton> : !generation?.appliedSheetId && <GenerationAction checkpoint={checkpoint} request={request} disabled={generation?.state === "queued" || generation?.state === "running"} onChanged={onChanged} />}
			<StudyLink variant="ghost" href={`/chat/${encodeURIComponent(checkpoint.source.chatId)}`}>{tr("Return to lesson")}</StudyLink>
		</div>
		{Boolean(error) && <StudyFailure error={error} onRetry={onChanged} />}
		{generation && <GenerationStatus generation={generation} request={request} onChanged={onChanged} />}
	</article>;
}
