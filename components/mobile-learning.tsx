"use client";

import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import Link from "next/link";
import { BookOpen, CalendarDays, ChevronRight, Network, Timer } from "lucide-react";
import { useTranslate } from "@/components/i18n";
import { cn } from "@/lib/utils";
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

export function TodayPlan({ plan }: { plan: CoachPlan | undefined }) {
	const tr = useTranslate();
	// Reserve the actual localized grid while loading so quick review stays under the thumb.
	return <section data-testid={plan ? "today-plan" : "today-plan-loading"} aria-busy={!plan} className="space-y-3 [overflow-wrap:anywhere]">
		<div className="flex flex-wrap items-baseline justify-between gap-x-2">
			<h2 className="text-lg font-semibold">{tr("Today's plan")}</h2>
			{!plan ? <span className="text-sm text-muted-foreground">{tr("Loading…")}</span>
				: plan.minutes > 0 && <span className="text-sm tabular-nums text-muted-foreground">{tr("About {minutes} min", { minutes: plan.minutes })}</span>}
		</div>
		{!plan || plan.minutes > 0 || plan.mistakes > 0 ? <dl aria-hidden={!plan} className="grid grid-cols-3 divide-x divide-border py-1 text-center">
			{[[tr("Due cards"), plan?.due], [tr("New cards"), plan?.newAvailable], [tr("To strengthen"), plan?.mistakes]].map(([label, count]) =>
				<div key={label} className="flex min-w-0 flex-col gap-1 px-1">
					<dt className="text-sm leading-tight text-muted-foreground">{label}</dt>
					<dd className="order-first text-xl font-semibold tabular-nums">{count ?? "—"}</dd>
				</div>)}
		</dl> : !plan.preparing && <p className="text-muted-foreground">{tr("No reviews are due right now.")}</p>}
		{plan && plan.tasks.length > 0 && <>
			<Link href="/coach" data-testid="today-start" prefetch={false}
				className="flex min-h-12 items-center justify-between gap-2 rounded-xl bg-primary px-4 py-2 font-semibold text-primary-foreground active:opacity-80">
				{tr("Start my session")}<ChevronRight className="size-5 shrink-0" aria-hidden="true" />
			</Link>
			<p className="text-sm text-muted-foreground">{plan.tasks.map(task => task.notion).join(" · ")}</p>
		</>}
		{plan?.preparing && <p role="status" className="text-sm text-muted-foreground">{tr("Preparing exercises…")}</p>}
		{plan?.nextLesson && <p className="text-sm"><span className="font-semibold">{tr("Next lesson")}</span>{" · "}{plan.nextLesson}</p>}
	</section>;
}

export function MobileTodayTitle() {
	const tr = useTranslate();
	return <>
		<h1 className="min-w-0 flex-1 font-prose text-xl font-semibold leading-tight">{tr("Today")}</h1>
		<Link href="/?view=graph" className="flex min-h-11 items-center gap-2 rounded-xl px-2 font-prose text-sm hover:bg-accent">
			<Network aria-hidden="true" className="size-5" />{tr("Graph")}
		</Link>
	</>;
}

export function MobileToday({ setup }: { setup?: ReactNode }) {
	const tr = useTranslate();
	const [chats] = useSessionList();
	const { plan, failed, refresh } = useCoachPlan();
	const lesson = chats?.find(chat => chat.kind === "teach" && chat.messageCount > 0);
	return <section data-testid="mobile-today" className="mx-auto flex w-full max-w-[46rem] flex-col gap-5 px-4 pb-6 pt-3 font-prose text-base">
		{setup}
		{!failed && <TodayPlan plan={plan} />}
		{failed && <p role="status" className="text-sm text-muted-foreground">{tr("The daily plan is unavailable.")}{" "}
			<button className="min-h-11 underline" onClick={refresh}>{tr("Try again")}</button></p>}
		<div className="divide-y divide-border border-y border-border">
			<Link href="/review?minutes=3" prefetch={false} className="flex min-h-14 items-center gap-3 py-3 font-semibold active:bg-accent">
				<Timer aria-hidden="true" className="size-5 shrink-0" />{tr("Review for 3 min")}
				<ChevronRight aria-hidden="true" className="ml-auto size-4 shrink-0 text-muted-foreground" />
			</Link>
			{lesson ? <Link href={`/chat/${encodeURIComponent(lesson.id)}`} aria-label={tr("Resume my lesson")}
				className="flex min-h-16 items-center gap-3 py-3 active:bg-accent">
				<BookOpen aria-hidden="true" className="size-5 shrink-0" />
				<span className="min-w-0 flex-1">
					<span className="block font-semibold">{tr("Resume my lesson")}</span>
					<span className="mt-1 line-clamp-2 text-sm leading-snug text-muted-foreground [overflow-wrap:anywhere]">{lesson.title}</span>
				</span>
				<ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
			</Link> : chats && <p className="py-4 text-muted-foreground">{tr("To start a course, tap Learn, then +.")}</p>}
		</div>
	</section>;
}

export const flashcardsLibraryPath = "/plugins/flashcards/library";

export function MobileTabs({ pathname, libraryOpen = false, onLearn, onNavigate, obscured = false }: {
	pathname: string;
	libraryOpen?: boolean;
	onLearn?: () => void;
	onNavigate?: () => void;
	obscured?: boolean;
}) {
	const tr = useTranslate();
	// Flashcards is a review destination. Keep the full viewport for other
	// plugin workspaces, including drawing canvases with touch gestures.
	const flashcards = pathname === flashcardsLibraryPath;
	if (!libraryOpen && pathname.startsWith("/plugins/") && !flashcards) return null;
	const tabs = [
		{ href: "/", title: tr("Today"), icon: CalendarDays, active: !libraryOpen && pathname === "/" },
		{ href: "#my-courses", title: tr("Learn"), icon: BookOpen, library: true, active: libraryOpen || pathname.startsWith("/chat/") },
		{ href: "/review", title: tr("Review"), icon: Timer, active: !libraryOpen && (pathname === "/review" || pathname === "/coach" || flashcards) },
		{ href: "/notions", title: tr("Concepts"), icon: Network, active: !libraryOpen && pathname === "/notions" },
	];
	// Retain the underlying page's height and focus target while the dialog
	// provides the only interactive copy of the tabs.
	return <nav aria-label={tr("Main navigation")} inert={obscured} aria-hidden={obscured || undefined}
		data-testid={obscured ? undefined : "mobile-tabs"} data-lesson={(!libraryOpen && pathname.startsWith("/chat/")) || undefined}
		className={cn("lh-mobile-tabs grid shrink-0 grid-cols-4 border-t border-border bg-background pt-1 font-prose text-sm", obscured && "invisible")}>
		{tabs.map(({ href, title, icon: Icon, active, library }) => <Link key={href} href={href} prefetch={false}
			onClick={library ? event => {
				event.preventDefault();
				if (!libraryOpen) onLearn?.();
			} : undefined}
			onNavigate={library ? undefined : onNavigate}
			aria-haspopup={library && !libraryOpen ? "dialog" : undefined}
			aria-current={active ? "page" : undefined}
			className="flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-lg text-muted-foreground active:bg-accent aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground">
			<Icon aria-hidden="true" className="size-5" /><span className="max-w-full break-words text-center leading-tight">{title}</span>
		</Link>)}
	</nav>;
}
