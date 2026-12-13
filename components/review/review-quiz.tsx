import { useId, useState, type ReactNode, type Ref } from "react";
import { Check, Lightbulb, X } from "lucide-react";
import { useTranslate } from "@/components/i18n";
import type { ShortReviewCurrent } from "@/src/core";
import { ReviewFigure } from "./review-figure";

/** The server owns the order, selection and correction, including on resume.
 * The hint is local to this presentation and never submits a command. */
export function ReviewQuiz({ card, quiz, disabled, pendingChoice, onChoose, markdown, feedbackRef }: {
	card: ShortReviewCurrent;
	quiz: NonNullable<ShortReviewCurrent["quiz"]>;
	disabled: boolean;
	pendingChoice?: number;
	onChoose: (index: number) => void;
	markdown: (text: string) => ReactNode;
	feedbackRef: Ref<HTMLElement>;
}) {
	const tr = useTranslate();
	const [hintOpen, setHintOpen] = useState(false);
	const hintId = useId();
	const feedbackId = useId();
	const selected = card.revealed ? quiz.selectedIndex : pendingChoice;
	const correct = card.revealed ? quiz.correctIndex : undefined;
	const success = correct !== undefined && selected === correct;
	return <div data-testid="review-quiz" className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
		<div className="text-[1.0625rem] font-medium leading-snug">{markdown(quiz.prompt)}</div>
		{quiz.diagram && <ReviewFigure diagram={quiz.diagram} />}
		{!card.revealed && <>
			<div className="flex items-center justify-between gap-2 text-sm">
				<span className="text-muted-foreground">{tr("Choose one answer")}</span>
				<button type="button" data-testid="review-hint" aria-expanded={hintOpen} aria-controls={hintId}
					disabled={disabled} onClick={() => setHintOpen(open => !open)}
					className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border px-3 font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default">
					<Lightbulb className="size-4 shrink-0" aria-hidden="true" />
					{tr(hintOpen ? "Hide hint" : "Show a hint")}
				</button>
			</div>
			<div id={hintId} hidden={!hintOpen} className="rounded-lg bg-accent px-3 py-2">{hintOpen && markdown(quiz.hint)}</div>
		</>}
		<div role="group" aria-label={tr("Your answer")} className="grid gap-2">
			{quiz.choices.map((choice, index) => {
				const chosen = selected === index;
				const right = correct === index;
				const wrong = card.revealed && chosen && !right;
				const label = chosen ? tr("Your answer") : right ? tr("Correct answer") : undefined;
				const tone = right ? "border-success bg-success/10"
					: wrong ? "border-error bg-error/10"
						: chosen ? "border-foreground bg-accent"
							: card.revealed ? "border-border text-muted-foreground" : "border-border bg-card enabled:hover:border-foreground enabled:hover:bg-accent";
				return <button key={index} type="button" data-testid="review-choice" disabled={disabled || card.revealed}
					aria-pressed={chosen} onClick={() => onChoose(index)}
					className={`flex min-h-12 w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-left leading-snug focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default ${tone}`}>
					{right ? <Check className="size-5 shrink-0 text-success" aria-hidden="true" />
						: wrong ? <X className="size-5 shrink-0 text-error" aria-hidden="true" />
							: <span className={`size-4 shrink-0 rounded-full border border-muted-foreground ${chosen ? "bg-foreground" : ""}`} aria-hidden="true" />}
					<span className="min-w-0 whitespace-pre-wrap">
						{label && <span className="block text-sm font-semibold">{label}{chosen && right && <> · {tr("Correct answer")}</>}</span>}
						{choice}
					</span>
				</button>;
			})}
		</div>
		{card.revealed && <section ref={feedbackRef} tabIndex={-1} aria-label={tr("Answer")} aria-describedby={feedbackId} className="space-y-2 focus:outline-none">
			<div id={feedbackId} role="status" data-testid="review-feedback" className={`space-y-1 rounded-xl border-l-4 px-3 py-2 ${success ? "border-success bg-success/10" : "border-error bg-error/10"}`}>
				<p className="font-semibold">{tr(success ? "Correct!" : "Not quite.")}</p>
				{!success && correct !== undefined && <span className="sr-only">{tr("Correct answer")} · {quiz.choices[correct]}</span>}
				{quiz.explanation && markdown(quiz.explanation)}
			</div>
			<details className="space-y-2">
				<summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">{tr("Original card")}</summary>
				{card.propositionName && <h3 className="font-semibold">{card.propositionName}</h3>}
				{card.question !== quiz.prompt && markdown(card.question)}
				{card.answer && <div className="border-t border-border pt-2">{markdown(card.answer)}</div>}
			</details>
		</section>}
	</div>;
}
