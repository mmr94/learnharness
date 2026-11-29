"use client";

import Link from "next/link";
import { useTranslate } from "@/components/i18n";
import { HostMarkdown } from "@/components/host-markdown";
import { messageAnchorId } from "@/src/core";
import type { StudySheetContent, StudySourceSnapshot } from "@/src/core";

const sections = [
	["objective", "Objective"], ["essentialIdea", "Key idea"], ["method", "Method"], ["workedExample", "Worked example"],
] as const;

export function SheetContentView({ content }: { content: StudySheetContent }) {
	const tr = useTranslate();
	return <div className="min-w-0 max-w-3xl space-y-8 font-prose text-base leading-relaxed" data-testid="study-sheet-content">
		{sections.map(([field, label]) => <section key={field} className="min-w-0">
			<h2 className="mb-3 font-prose text-lg font-semibold">{tr(label)}</h2>
			<div className="min-w-0 overflow-x-auto"><HostMarkdown text={content[field]} /></div>
		</section>)}
		<section className="min-w-0">
			<h2 className="mb-3 font-prose text-lg font-semibold">{tr("Common pitfalls")}</h2>
			{content.pitfalls.length ? <ul className="list-disc space-y-3 pl-5">{content.pitfalls.map((pitfall, index) => <li key={index} className="min-w-0"><HostMarkdown text={pitfall} /></li>)}</ul>
				: <p className="text-muted-foreground">{tr("No additional pitfalls recorded.")}</p>}
		</section>
		<section className="min-w-0 rounded-lg border border-border bg-card p-4 sm:p-5">
			<h2 className="mb-3 font-prose text-lg font-semibold">{tr("Recall question")}</h2>
			<HostMarkdown text={content.recallQuestion} />
			<p className="mt-3 text-sm text-muted-foreground">{tr("Try answering from memory before returning to the explanation.")}</p>
		</section>
		<section className="min-w-0">
			<h2 className="mb-3 font-prose text-lg font-semibold">{tr("Transfer exercise")}</h2>
			<HostMarkdown text={content.transferExercise} />
		</section>
	</div>;
}

export function studySourceHref(source: Pick<StudySourceSnapshot, "chatId">, messageId: string) {
	return `/chat/${encodeURIComponent(source.chatId)}#${encodeURIComponent(messageAnchorId(messageId))}`;
}

export function SheetSourceList({ source }: { source: StudySourceSnapshot }) {
	const tr = useTranslate();
	return <section className="mt-8 min-w-0 border-t border-border pt-5">
		<h2 className="font-prose text-lg font-semibold">{tr("Lesson sources")}</h2>
		<p className="mt-2 break-words font-prose text-base text-muted-foreground">{source.nodeTitle}</p>
		<ul className="mt-4 space-y-3">
			{source.evidence.map(evidence => <li key={evidence.id} className="min-w-0 rounded-md border border-border px-4 py-3">
				<div className="flex flex-wrap items-center justify-between gap-2 font-prose text-sm">
					<p>{tr(evidence.kind === "explanation" ? "Explanation" : evidence.kind === "practice" ? "Practice attempt" : "Recorded question and answer")}</p>
					{evidence.observedResult && <span className="text-muted-foreground">{tr(evidence.observedResult === "correct" ? "Correct answer recorded" : evidence.observedResult === "incorrect" ? "Answer to revisit" : "Not graded")}</span>}
				</div>
				<Link className="mt-2 inline-flex min-h-11 items-center font-prose text-sm underline underline-offset-4 hover:text-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring" href={studySourceHref(source, evidence.messageId)}>{tr("Open source in lesson")}</Link>
				{evidence.kind === "explanation" && <details className="mt-2 font-prose text-sm">
					<summary className="min-h-11 cursor-pointer py-3 underline underline-offset-4">{tr("Read source excerpt")}</summary>
					<div className="min-w-0 overflow-x-auto pb-2"><HostMarkdown text={evidence.text} /></div>
				</details>}
			</li>)}
		</ul>
	</section>;
}
