import { useId, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, Lightbulb, X } from "lucide-react";
import { useTranslate } from "@/components/i18n";
import { Button } from "@/components/ui/button";
import { isReviewNumber, type ShortReviewCurrent } from "@/src/core";
import { ReviewFigure } from "./review-figure";

const submitStyle = "h-auto min-h-12 w-full cursor-pointer whitespace-normal rounded-xl px-3 py-2 text-base";

function NumberAnswer({ unit, disabled, pending, onCheck }: {
	unit: string;
	disabled: boolean;
	pending?: string;
	onCheck: (value: string) => void;
}) {
	const tr = useTranslate();
	const input = useRef<HTMLInputElement>(null);
	const [draft, setDraft] = useState("");
	const value = pending ?? draft;
	const valid = isReviewNumber(value);
	const errorId = useId();
	const invalid = !valid && value !== "" && !/^[+−-]?[.,]?$/.test(value);
	// iOS's decimal keypad can omit the minus key. Keep the keyboard open
	// and move the caret to the end of the signed value.
	const toggleSign = () => {
		setDraft(/^[−-]/.test(value) ? value.slice(1) : "-" + value.replace(/^\+/, ""));
		input.current?.focus();
	};
	return <form className="space-y-2" onSubmit={event => {
		event.preventDefault();
		if (!disabled && valid) onCheck(value);
	}}>
		<div className="flex items-center gap-2">
			<Button type="button" variant="outline" aria-label={tr("Change sign")} data-testid="review-sign"
				className="size-12 cursor-pointer rounded-xl text-xl" disabled={disabled}
				onMouseDown={event => event.preventDefault()} onClick={toggleSign}>±</Button>
			<label className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border bg-card px-3 focus-within:ring-2 focus-within:ring-ring">
				<span className="sr-only">{tr("Your answer")}</span>
				<input ref={input} data-testid="review-number" type="text" inputMode="decimal" enterKeyHint="done"
					autoComplete="off" spellCheck={false} readOnly={pending !== undefined} value={value}
					aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined}
					onChange={event => setDraft(event.currentTarget.value)}
					className="min-h-11 w-full min-w-0 bg-transparent text-base tabular-nums outline-none max-[928px]:scroll-mb-16" />
				{unit && <span className="max-w-1/2 shrink-0">{unit}</span>}
			</label>
		</div>
		{invalid && <p id={errorId} role="status" className="text-sm text-error">{tr("Enter a number using a comma or a decimal point, without the unit.")}</p>}
		<Button type="submit" className={submitStyle} data-testid="review-check" disabled={disabled || !valid}>{tr("Check my answer")}</Button>
	</form>;
}

/** The server owns the order, selection and correction, including on resume.
 * The hint is local to this presentation and never submits a command. */
export function ReviewQuiz({ card, quiz, disabled, pending, onAnswer, markdown, feedbackRef }: {
	card: ShortReviewCurrent;
	quiz: NonNullable<ShortReviewCurrent["quiz"]>;
	disabled: boolean;
	pending?: { choice?: number; value?: string };
	onAnswer: (fields: { choice?: number; value?: string }) => void;
	markdown: (text: string) => ReactNode;
	feedbackRef: Ref<HTMLElement>;
}) {
	const tr = useTranslate();
	const [hintOpen, setHintOpen] = useState(false);
	const hintId = useId();
	const feedbackId = useId();
	const selected = card.revealed ? quiz.selectedIndex : pending?.choice;
	const correct = card.revealed ? quiz.correctIndex : undefined;
	const success = quiz.kind === "numeric" ? quiz.isCorrect : correct !== undefined && selected === correct;
	const instruction = quiz.kind === "numeric" ? tr("Enter a number")
		: quiz.kind === "explain" ? tr("Explain in your own words") : tr("Choose one answer");
	const spacing = quiz.kind === "numeric" && !card.revealed ? "space-y-3 max-[928px]:space-y-[5px]" : "space-y-3";
	return <div data-testid="review-quiz" className={`min-w-0 [overflow-wrap:anywhere] ${spacing}`}>
		{quiz.level && <p data-testid="review-level" className="text-sm font-medium text-muted-foreground">
			{tr(quiz.level === "reinforce" ? "Reinforcement" : quiz.level === "challenge" ? "Challenge" : "Application")}
		</p>}
		<div className="text-[1.0625rem] font-medium leading-snug">{markdown(quiz.prompt)}</div>
		{quiz.diagram && <ReviewFigure diagram={quiz.diagram} />}
		{!card.revealed && <>
			<div className="flex items-center justify-between gap-2 text-sm">
				<span className="text-muted-foreground">{instruction}</span>
				<button type="button" data-testid="review-hint" aria-expanded={hintOpen} aria-controls={hintId}
					disabled={disabled} onClick={() => setHintOpen(open => !open)}
					className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border px-3 font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default">
					<Lightbulb className="size-4 shrink-0" aria-hidden="true" />
					{tr(hintOpen ? "Hide hint" : "Show a hint")}
				</button>
			</div>
			<div id={hintId} hidden={!hintOpen} className="rounded-lg bg-accent px-3 py-2">{hintOpen && markdown(quiz.hint)}</div>
		</>}
		{quiz.kind === "numeric" ? !card.revealed && <NumberAnswer unit={quiz.unit} disabled={disabled} pending={pending?.value}
			onCheck={value => onAnswer({ value })} />
			: quiz.kind === "explain" ? !card.revealed && <Button type="button" className={submitStyle} data-testid="review-compare"
				disabled={disabled} onClick={() => onAnswer({})}>{tr("Compare with the solution")}</Button>
			: <div role="group" aria-label={tr("Your answer")} className="grid gap-2">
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
					aria-pressed={chosen} onClick={() => onAnswer({ choice: index })}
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
		</div>}
		{card.revealed && <section ref={feedbackRef} tabIndex={-1} aria-label={tr("Answer")} aria-describedby={feedbackId} className="space-y-2 focus:outline-none">
			<div id={feedbackId} role="status" data-testid="review-feedback" className={`space-y-1 rounded-xl border-l-4 px-3 py-2 ${quiz.kind === "explain" ? "border-border bg-accent" : success ? "border-success bg-success/10" : "border-error bg-error/10"}`}>
				<p className="font-semibold">{tr(quiz.kind === "explain" ? "Example answer" : success ? "Correct!" : "Not quite.")}</p>
				{quiz.kind === "explain" && quiz.solution && markdown(quiz.solution)}
				{quiz.kind === "numeric" && <>
					<p>{tr("Your answer")} · <strong>{quiz.enteredValue} {quiz.unit}</strong></p>
					{!success && <p>{tr("Correct answer")} · <strong>{quiz.correctValue} {quiz.unit}</strong></p>}
				</>}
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
