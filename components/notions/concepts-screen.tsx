"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslate } from "@/components/i18n";
import { useNotifyHub } from "@/components/server-events";
import { StudyButton, StudyFailure, StudyLink, StudyLoading, StudyShell, useStudyResource, useStudyUpdates } from "@/components/study/common";
import { studySourceHref } from "@/components/study/sheet-content";
import type { CoachConcept, CoachPlan, StudyConcept, StudyConceptPage } from "@/src/core";
import { useCoachPlan } from "./use-coach-plan";

const pageSize = 20;

const levels = { new: "Discovery", fragile: "Needs practice", developing: "Developing", solid: "Solid" } as const;

function ConceptProgress({ concept, ready }: { concept: CoachConcept; ready: boolean }) {
	const { locale, tr } = useLocale();
	const recommended = new Date(concept.nextAt);
	return <div className="mb-3 space-y-1 text-sm">
		<p>{tr("Attempts: {count} · Correct without hints: {independent}", { count: concept.attempts, independent: concept.independent })}</p>
		{ready ? <StudyLink href="/coach" prefetch={false}>{tr("Daily session")}</StudyLink>
			: recommended.getTime() <= Date.now() ? <p>{tr("Practise this concept again today.")}</p>
				: <p>{tr("Suggested practice on {date}", { date: recommended.toLocaleDateString(locale, { dateStyle: "medium" }) })}</p>}
		{concept.related.length > 0 && <p><span className="font-semibold">{tr("Studied together")}</span>{" · "}{concept.related.join(" · ")}</p>}
	</div>;
}

export function ConceptList({ items, plan }: { items: StudyConcept[]; plan?: CoachPlan }) {
	const tr = useTranslate();
	const byCard = new Map<string, CoachConcept>();
	for (const concept of plan?.concepts ?? []) for (const id of concept.cardIds) byCard.set(id, concept);
	return <ul className="divide-y divide-border">
		{items.map(item => {
			const concept = item.kind === "automatic" ? byCard.get(item.id) : undefined;
			return <li key={item.kind + item.id} className="min-w-0 py-3 font-prose leading-relaxed [overflow-wrap:anywhere]">
			<details>
				<summary data-level={concept?.level} className="min-h-11 cursor-pointer py-2 font-semibold">{item.name}
					{concept && <span className="ml-2 inline-block rounded-md border border-border px-2 py-0.5 text-sm font-normal">{tr(levels[concept.level])}</span>}
				</summary>
				{concept && <ConceptProgress concept={concept} ready={Boolean(plan?.tasks.some(t => concept.cardIds.includes(t.cardId)))} />}
				{item.kind === "automatic" ? <>
					<p className="whitespace-pre-wrap">{item.question}</p>
					<details>
						<summary className="min-h-11 cursor-pointer py-3 text-sm underline underline-offset-4">{tr("Reveal answer")}</summary>
						<p className="whitespace-pre-wrap">{item.answer}</p>
					</details>
				</> : <p className="whitespace-pre-wrap">{item.statement}</p>}
				{item.source && <StudyLink variant="ghost" className="mt-1 px-0 underline underline-offset-4" prefetch={false}
					href={studySourceHref(item.source, item.source.messageId)}>{tr("Open source in lesson")}</StudyLink>}
			</details>
		</li>;
		})}
	</ul>;
}

export function ConceptsScreen() {
	const tr = useTranslate();
	const hub = useNotifyHub();
	const { plan, failed, refresh: retryPlan } = useCoachPlan();
	const [offset, setOffset] = useState(0);
	const top = useRef<HTMLDivElement>(null);
	const { data, error, loading, refresh } = useStudyResource<StudyConceptPage>(`notions?offset=${offset}&limit=${pageSize}`);
	useStudyUpdates(refresh);
	useEffect(() => {
		const off = hub?.subscribe("chats-changed", refresh);
		const onVisible = () => { if (!document.hidden) refresh(); };
		window.addEventListener("lh:graph-revision", refresh);
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			off?.();
			window.removeEventListener("lh:graph-revision", refresh);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [hub, refresh]);
	useEffect(() => {
		if (data && offset > 0 && offset >= data.total) setOffset(Math.max(0, Math.ceil(data.total / pageSize) - 1) * pageSize);
	}, [data, offset]);
	function move(next: number) {
		setOffset(next);
		top.current?.focus();
		top.current?.scrollIntoView({ block: "start" });
	}
	const automatic = data?.items.filter(item => item.kind === "automatic") ?? [];
	const graph = data?.items.filter(item => item.kind === "graph") ?? [];
	return <StudyShell title={tr("Concepts")}>
		<div ref={top} tabIndex={-1} className="mb-5 flex flex-wrap gap-2">
			<StudyLink href="/coach" prefetch={false}>{tr("Daily session")}</StudyLink>
			<StudyLink href="/?view=graph">{tr("Knowledge graph")}</StudyLink>
			<StudyLink href="/plugins/flashcards/library">{tr("Open Flashcards")}</StudyLink>
		</div>
		{failed && <p role="status" className="text-sm text-muted-foreground">{tr("Progress is unavailable.")}{" "}
			<StudyButton variant="ghost" onClick={retryPlan}>{tr("Try again")}</StudyButton></p>}
		{loading && !data && <StudyLoading message="Loading…" />}
		{Boolean(error) && <StudyFailure error={error} onRetry={refresh} />}
		{!error && data && <>
			{data.pending > 0 && <p role="status" className="mb-3 text-sm text-muted-foreground">{tr("Preparing review cards…")}</p>}
			{data.failed > 0 && <p role="status" className="mb-3 text-sm">{tr("Some reviews could not be prepared.")}</p>}
			{data.cardsUnavailable && <p role="alert" className="mb-3 text-sm">{tr("Automatic cards could not be loaded.")} <StudyButton variant="ghost" onClick={refresh}>{tr("Try again")}</StudyButton></p>}
			{!data.total && !data.pending && !data.failed && !data.cardsUnavailable &&
				<p className="font-prose text-muted-foreground">{tr("Concepts from your lessons and practice will appear here.")}</p>}
			{automatic.length > 0 && <section>
				<h2 className="font-prose text-lg font-semibold">{tr("Automatic reviews")}</h2>
				{Boolean(plan?.concepts.length) && <p className="mt-1 text-sm text-muted-foreground">
					{tr("These estimates use practice answers and corrections. Solid means two different exercises solved without hints at least a day apart.")}
				</p>}
				<ConceptList items={automatic} plan={plan} />
			</section>}
			{graph.length > 0 && <section>
				<h2 className="font-prose text-lg font-semibold">{tr("From the graph")}</h2>
				<ConceptList items={graph} />
			</section>}
			{data.total > pageSize && <nav aria-label={tr("Concepts")} className="flex flex-wrap justify-between gap-2 border-t border-border pt-3">
				<StudyButton variant="outline" disabled={!offset} onClick={() => move(offset - pageSize)}>{tr("Previous")}</StudyButton>
				<StudyButton variant="outline" disabled={offset + pageSize >= data.total} onClick={() => move(offset + pageSize)}>{tr("Next")}</StudyButton>
			</nav>}
		</>}
	</StudyShell>;
}
