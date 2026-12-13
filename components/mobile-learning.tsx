"use client";

import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import Link from "next/link";
import { BookOpen, CalendarDays, ChevronRight, Network, Timer } from "lucide-react";
import { useTranslate } from "@/components/i18n";
import type { ChatListItem, CoachPlan } from "@/src/core";
import { useCoachPlan } from "@/components/notions/use-coach-plan";

// Keep a single list and a single notification subscription. The sidebar
// already refreshes this newest-first projection after turns and deletions.
type Sessions = [ChatListItem[] | null, Dispatch<SetStateAction<ChatListItem[] | null>>];
const SessionsContext = createContext<Sessions | null>(null);

export function SessionListProvider({ children }: { children: ReactNode }) {
	const state = useState<ChatListItem[] | null>(null);
	return <SessionsContext.Provider value={state}>{children}</SessionsContext.Provider>;
}

export function useSessionList() {
	const state = useContext(SessionsContext);
	if (!state) throw new Error("Missing session list provider");
	return state;
}

export function TodayPlan({ plan }: { plan: CoachPlan }) {
	const tr = useTranslate();
	return <section data-testid="today-plan" className="space-y-2 font-prose [overflow-wrap:anywhere]">
		<div className="flex flex-wrap items-baseline justify-between gap-x-2">
			<h2 className="font-semibold">{tr("Today's plan")}</h2>
			{plan.minutes > 0 && <span className="text-sm tabular-nums">{tr("About {minutes} min", { minutes: plan.minutes })}</span>}
		</div>
		{plan.minutes > 0 || plan.mistakes > 0 ? <dl className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
			{[[tr("Due cards"), plan.due], [tr("New cards"), plan.newAvailable], [tr("To strengthen"), plan.mistakes]].map(([label, count]) =>
				<div key={label} className="flex gap-1"><dt>{label}</dt><dd className="font-semibold tabular-nums text-foreground">{count}</dd></div>)}
		</dl> : !plan.preparing && <p className="text-sm text-muted-foreground">{tr("No reviews are due right now.")}</p>}
		{plan.tasks.length > 0 && <Link href="/coach" data-testid="today-start" prefetch={false}
			className="flex min-h-11 items-center justify-between gap-2 rounded-xl bg-primary px-4 py-2 font-semibold text-primary-foreground active:opacity-80">
			{tr("Start my session")}<ChevronRight className="size-4 shrink-0" aria-hidden="true" />
		</Link>}
		{plan.preparing && <p role="status" className="text-sm text-muted-foreground">{tr("Preparing exercises…")}</p>}
		{plan.tasks.length > 0 && <p className="text-sm">{plan.tasks.map(task => task.notion).join(" · ")}</p>}
		{plan.nextLesson && <p className="text-sm"><span className="font-semibold">{tr("Next lesson")}</span>{" · "}{plan.nextLesson}</p>}
	</section>;
}

export function MobileTodayTitle() {
	const tr = useTranslate();
	return <>
		<h1 className="min-w-0 flex-1 font-title text-3xl tracking-tight">{tr("Today")}</h1>
		<Link href="/?view=graph" className="flex min-h-11 items-center gap-1 px-2 font-ui text-xs hover:bg-accent">
			<Network aria-hidden="true" className="size-4" />{tr("Graph")}
		</Link>
	</>;
}

export function MobileToday() {
	const tr = useTranslate();
	const [chats] = useSessionList();
	const { plan, failed, refresh } = useCoachPlan();
	const lesson = chats?.find(chat => chat.kind === "teach" && chat.messageCount > 0);
	return <section data-testid="mobile-today" className="mx-auto flex w-full max-w-[46rem] flex-col gap-2 px-4 pb-4">
		<Link href="/review?minutes=3" prefetch={false} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2 font-prose font-semibold hover:bg-accent">
			<Timer aria-hidden="true" className="size-5" />{tr("Review for 3 min")}
		</Link>
		{chats ? <Link href={lesson ? `/chat/${encodeURIComponent(lesson.id)}` : "/chat/new"}
			aria-label={tr(lesson ? "Resume my lesson" : "New session")}
			className="flex min-h-16 items-center gap-3 rounded-xl border border-border bg-card px-4 py-2 font-prose hover:bg-accent">
			<BookOpen aria-hidden="true" className="size-5 shrink-0" />
			<span className="min-w-0 flex-1">
				<span className="block font-semibold">{tr(lesson ? "Resume my lesson" : "New session")}</span>
				{lesson && <span className="block truncate text-sm text-muted-foreground">{lesson.title}</span>}
			</span>
			<ChevronRight aria-hidden="true" className="size-4 shrink-0" />
		</Link> : <div aria-hidden="true" className="min-h-16" />}
		{plan && <TodayPlan plan={plan} />}
		{failed && <p role="status" className="text-sm text-muted-foreground">{tr("The daily plan is unavailable.")}{" "}
			<button className="min-h-11 underline" onClick={refresh}>{tr("Try again")}</button></p>}
	</section>;
}

export function MobileTabs({ pathname }: { pathname: string }) {
	const tr = useTranslate();
	// Plugin workspaces own their full viewport, including canvas gestures.
	if (pathname.startsWith("/plugins/")) return null;
	const tabs = [
		{ href: "/", title: tr("Today"), icon: CalendarDays, active: pathname === "/" },
		{ href: "/chat/new", title: tr("Learn"), icon: BookOpen, active: pathname.startsWith("/chat/") },
		{ href: "/review", title: tr("Review"), icon: Timer, active: pathname === "/review" || pathname === "/coach" },
		{ href: "/notions", title: tr("Concepts"), icon: Network, active: pathname === "/notions" },
	];
	return <nav aria-label={tr("Main navigation")} data-testid="mobile-tabs" data-lesson={pathname.startsWith("/chat/") || undefined} className="lh-mobile-tabs grid shrink-0 grid-cols-4 border-t border-border bg-background pt-1 font-prose text-sm">
		{tabs.map(({ href, title, icon: Icon, active }) => <Link key={href} href={href} prefetch={false}
			aria-current={active ? "page" : undefined}
			className="flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-lg text-muted-foreground active:bg-accent aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground">
			<Icon aria-hidden="true" className="size-5" /><span className="max-w-full break-words text-center leading-tight">{title}</span>
		</Link>)}
	</nav>;
}
