"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslate } from "@/components/i18n";
import { useSessionList } from "@/components/mobile-learning";
import { useSidebar } from "@/components/sidebar";
import { StudyButton, StudyFailure, StudyLink, StudyLoading, StudyShell, useStudyUpdates } from "@/components/study/common";
import { getCoachPlan, submitCoachAnswer } from "@/lib/coach-client";
import { StudyRequestError } from "@/lib/study-client";
import type { CoachAttempt, CoachFeedback, CoachKind, CoachPlan, CoachTask } from "@/src/core";

const kinds: Record<CoachKind, string> = {
	quiz: "Multiple choice", cloze: "Fill in the blank", open: "Open question", code: "Find the bug",
	scenario: "Scenario", explain: "Explain in your own words", diagram: "Complete the diagram", practice: "Practical exercise",
};
const outcomes: Record<CoachAttempt["result"], string> = {
	correct: "Correct answer", partial: "Partly correct", incorrect: "Answer to revisit", ungraded: "Not assessed",
};

/** Never store answers in the browser. The tab remembers that help was seen,
 * even if the learner returns to this exercise after reopening the page. */
function hintSeen(id: string) {
	try { return sessionStorage.getItem("lh:coach:hint:" + id) === "1"; }
	catch { return false; }
}

export function CoachExerciseView({ task, position, total, onNext, reload, submit = submitCoachAnswer }: {
	task: CoachTask; position: number; total: number;
	onNext: (attempt: CoachAttempt) => void; reload: () => void; submit?: typeof submitCoachAnswer;
}) {
	const tr = useTranslate();
	const { mobile } = useSidebar();
	const [answer, setAnswer] = useState("");
	const [assisted, setAssisted] = useState(() => hintSeen(task.id));
	const [feedback, setFeedback] = useState<CoachFeedback>();
	const [error, setError] = useState<unknown>();
	const [busy, setBusy] = useState(false);
	const request = useRef<AbortController | null>(null);
	const heading = useRef<HTMLHeadingElement>(null);
	const correction = useRef<HTMLHeadingElement>(null);
	const hint = useRef<HTMLParagraphElement>(null);
	const hintKey = "lh:coach:hint:" + task.id;
	const stale = error instanceof StudyRequestError && [404, 409].includes(error.status);
	const uncertain = error instanceof StudyRequestError && error.uncertain;
	const locked = busy || stale || uncertain;
	useEffect(() => {
		if (position > 1) {
			heading.current?.focus();
			heading.current?.scrollIntoView?.({ block: "start" });
		}
		return () => request.current?.abort();
	}, [position]);
	useEffect(() => {
		if (feedback) {
			correction.current?.focus();
			correction.current?.scrollIntoView?.({ block: "start" });
		}
	}, [feedback]);
	useEffect(() => {
		if (assisted) hint.current?.scrollIntoView?.({ block: "nearest" });
	}, [assisted]);

	async function check() {
		if (request.current || feedback || stale || !answer.trim()) return;
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		setError(undefined);
		try {
			const result = await submit({ exerciseId: task.id, answer, assisted }, controller.signal);
			if (controller.signal.aborted) return;
			if (result.attempt.exerciseId !== task.id || result.attempt.cardId !== task.cardId)
				throw new StudyRequestError("invalid_response", "Exercise changed", 409);
			try { sessionStorage.removeItem(hintKey); } catch { /* Optional tab storage. */ }
			setFeedback(result);
		} catch (reason) {
			if (!controller.signal.aborted) setError(reason);
		} finally {
			request.current = null;
			if (!controller.signal.aborted) setBusy(false);
		}
	}

	return <section data-testid="coach-task" className="space-y-2 sm:space-y-3">
		<p className="text-sm text-muted-foreground">{tr("Exercise {number} of {total}", { number: position, total })} · {tr(kinds[task.kind])}</p>
		<h2 className={mobile ? "scroll-mt-12 text-xl font-semibold" : "scroll-mt-12 font-title text-2xl"} tabIndex={-1} ref={heading}>{task.notion}</h2>
		<p className={task.kind === "code" ? "whitespace-pre-wrap font-mono text-sm" : "whitespace-pre-wrap"}>{task.prompt}</p>
		{task.diagram && <pre className="max-w-full overflow-x-auto rounded-md border border-border p-3 font-mono text-sm" tabIndex={0}>{task.diagram}</pre>}
		{feedback ? <div data-testid="coach-feedback" className="space-y-3">
			<h3 className="font-semibold" tabIndex={-1} ref={correction}>{tr(outcomes[feedback.attempt.result])}
				{feedback.attempt.assisted && <span className="font-normal"> · {tr("With a hint")}</span>}
			</h3>
			<p className="whitespace-pre-wrap text-muted-foreground">{tr("Your answer")}{" · "}{answer}</p>
			{feedback.feedback && <p className="whitespace-pre-wrap">{feedback.feedback}</p>}
			<p className="whitespace-pre-wrap rounded-lg border border-border bg-card p-3"><strong className="block">{tr("Suggested solution")}</strong>{feedback.solution}</p>
			<p className="whitespace-pre-wrap">{feedback.explanation}</p>
			<div className="sticky bottom-0 bg-background py-2">
				<StudyButton type="button" className="h-auto w-full" data-testid="coach-next" onClick={() => onNext(feedback.attempt)}>
					{position === total ? tr("See my session summary") : tr("Next exercise")}
				</StudyButton>
			</div>
		</div> : <form className="space-y-2 sm:space-y-3" onSubmit={event => { event.preventDefault(); void check(); }}>
			{task.kind === "quiz" ? <fieldset disabled={locked} className="min-w-0 space-y-1 sm:space-y-2">
				<legend className="sr-only">{tr("Your answer")}</legend>
				{task.choices?.map(choice => <label key={choice} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 has-checked:bg-accent focus-within:ring-2 focus-within:ring-ring">
					<input type="radio" name="answer" className="size-4 shrink-0" value={choice} checked={answer === choice} onChange={() => setAnswer(choice)} />
					<span className="min-w-0 whitespace-pre-wrap">{choice}</span>
				</label>)}
			</fieldset> : <label className="block">{tr("Your answer")}
				<textarea rows={task.kind === "cloze" ? 2 : 4} maxLength={4000} disabled={locked} value={answer}
					spellCheck={task.kind === "code" ? false : undefined} autoCapitalize={task.kind === "code" ? "off" : undefined}
					className={`mt-2 block w-full rounded-md border border-border bg-background p-3 text-base ${task.kind === "code" ? "font-mono" : ""}`}
					onChange={event => setAnswer(event.target.value)} />
			</label>}
			{assisted && <p role="status" ref={hint} className="scroll-mb-16 whitespace-pre-wrap rounded-md bg-accent px-3 py-2 sm:scroll-mb-20 sm:py-3">{task.hint}</p>}
			{stale ? <div role="alert">
				<p>{tr("This exercise has changed or is already complete.")}</p>
				<StudyButton type="button" variant="outline" onClick={reload}>{tr("Refresh my session")}</StudyButton>
			</div> : <>
				{Boolean(error) && <StudyFailure error={error} />}
				<div className="sticky bottom-0 flex flex-wrap gap-2 bg-background py-2">
					{!assisted && <StudyButton type="button" variant="outline" data-testid="coach-hint" disabled={locked} onClick={() => {
						try { sessionStorage.setItem(hintKey, "1"); } catch { /* Keep in memory. */ }
						setAssisted(true);
					}}>{tr("Show a hint")}</StudyButton>}
					<StudyButton type="submit" className="h-auto min-w-0 flex-1" data-testid="coach-submit" disabled={!answer.trim() || busy}>
						{busy ? tr("Checking your answer…") : uncertain ? tr("Retry the same request") : tr("Check my answer")}
					</StudyButton>
				</div>
			</>}
		</form>}
	</section>;
}

export function CoachScreen() {
	const tr = useTranslate();
	const { mobile } = useSidebar();
	const [chats] = useSessionList();
	const lesson = chats?.find(chat => chat.kind === "teach" && chat.messageCount > 0);
	const [plan, setPlan] = useState<CoachPlan>();
	const [attempts, setAttempts] = useState<CoachAttempt[]>([]);
	const [error, setError] = useState<unknown>();
	const [revision, setRevision] = useState(0);
	const summary = useRef<HTMLHeadingElement>(null);
	const task = plan?.tasks[attempts.length];
	const complete = attempts.length > 0 && !task;
	const reload = useCallback(() => {
		setError(undefined);
		setPlan(undefined);
		setAttempts([]);
		setRevision(n => n + 1);
	}, []);
	useEffect(() => {
		// An explicit reminder click can resume a completed session, but
		// must leave the current exercise (including its feedback) intact.
		const worker = navigator.serviceWorker;
		if (!worker || task) return;
		const resume = (event: MessageEvent) => {
			if (event.data === "coach-reminder") reload();
		};
		worker.addEventListener("message", resume);
		return () => worker.removeEventListener("message", resume);
	}, [task, reload]);
	// A new background task must never move or replace a half-answered question.
	useStudyUpdates(() => { if (plan && !plan.tasks.length) setRevision(n => n + 1); });
	useEffect(() => {
		const controller = new AbortController();
		void getCoachPlan(controller.signal).then(result => {
			if (!controller.signal.aborted) { setPlan(result); setError(undefined); }
		}, reason => { if (!controller.signal.aborted) setError(reason); });
		return () => controller.abort();
	}, [revision]);
	useEffect(() => { if (complete) summary.current?.focus(); }, [complete]);

	// The bottom tabs already navigate home and to concepts. Keep the
	// direct lesson and timed review links, which carry a specific intent.
	const nextActions = (plan || Boolean(error)) && <div className={mobile ? "grid gap-2" : "flex flex-wrap gap-2"}>
		<StudyLink href="/review?minutes=3" prefetch={false} variant={mobile ? "ghost" : "outline"}
			className={mobile ? "h-auto rounded-xl bg-primary font-prose text-base font-semibold text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground dark:hover:bg-primary/90" : undefined}>
			{tr("Review for 3 min")}
		</StudyLink>
		{lesson && <StudyLink href={`/chat/${encodeURIComponent(lesson.id)}`} className={mobile ? "h-auto rounded-xl font-prose text-base" : undefined}>
			{tr("Resume my lesson")}
		</StudyLink>}
		{!mobile && <>
			<StudyLink href="/notions">{tr("Concepts")}</StudyLink>
			<StudyLink href="/">{tr("Today")}</StudyLink>
		</>}
		{plan && !error && <StudyButton type="button" variant="ghost" onClick={reload}>{tr("Refresh my session")}</StudyButton>}
	</div>;

	return <StudyShell title={tr("Daily session")}>
		<div className="mx-auto max-w-2xl space-y-4 font-prose text-lg leading-relaxed [overflow-wrap:anywhere]">
			{Boolean(error) && <StudyFailure error={error} onRetry={reload} />}
			{!plan && !error && <StudyLoading message="Loading…" />}
			{task && plan ? <CoachExerciseView key={task.id} task={task} position={attempts.length + 1} total={plan.tasks.length}
				onNext={attempt => setAttempts(previous => [...previous, attempt])} reload={reload} /> : <>
				{complete && <section data-testid="coach-complete" className="space-y-2">
					<h2 ref={summary} tabIndex={-1} className={mobile ? "text-xl font-semibold" : "font-title text-2xl"}>{tr("Session complete")}</h2>
					<ol>{attempts.map((attempt, i) => <li key={attempt.exerciseId} className="border-b border-border py-2">
						{plan?.tasks[i]?.notion} · {tr(outcomes[attempt.result])}{attempt.assisted && <span> · {tr("With a hint")}</span>}
					</li>)}</ol>
				</section>}
				{plan && !complete && <p role="status">{plan.preparing ? tr("Preparing your exercises…") : tr("No exercises are ready yet. Continue a lesson or review your cards.")}</p>}
				{mobile && nextActions}
				{plan?.nextLesson && <p className="whitespace-pre-wrap"><strong className="block">{tr("Suggested next lesson")}</strong>{plan.nextLesson}</p>}
				{!mobile && nextActions}
			</>}
		</div>
	</StudyShell>;
}
