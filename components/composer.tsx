"use client";
import { UiText, useTranslate } from "@/components/i18n";
import { composingQuestionKey } from "@/components/plugin-question-keys";


import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ArrowRightIcon, ArrowUpIcon, CornerDownLeftIcon, SquareIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PathInput } from "@/components/path-input";
import { AttachFilesButton } from "@/components/attach-files-button";
import { MobilePhotoPicker, MobilePhotoPreview, type MobilePhotos } from "@/components/mobile-photos";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/**
 * The chat composer — content row ONLY (the persistent rounded shell lives in
 * the chat view's overlay, so the shell can later morph chat → question
 * without remounting).
 *
 * Corner-radius math (concentric with the shell): shell rounded-2xl (16px) −
 * row padding p-1.5 (6px) = button rounded-[10px] = 25% of the 40px button.
 */
/** What one Enter press does, in precedence order: stop a busy stream,
 *  otherwise send the message, otherwise — practice sessions only — fire
 *  the next-problem signal while the between-problems pause is live
 *  (owner round 16: Enter on an EMPTY composer is the go-ahead; typing
 *  anything makes Enter a send again). Pure so the static-render harness
 *  can pin the decision (key events can't be simulated in
 *  renderToStaticMarkup). */
export function enterAction(state: {
	busy: boolean;
	canSend: boolean;
	/** The between-problems pause is live: practice session, nothing
	 *  active, no turn/compaction in flight (the caller's fold). */
	nextProblem?: boolean;
}): "stop" | "send" | "next" | "none" {
	// Composer steering (owner arc 2026-10-03): while a turn runs, typed
	// text makes Enter a STEER (the queue-and-redirect send); Enter with
	// an empty composer stays the stop shortcut. The button itself keeps
	// the square — Stop stays one click away at all times.
	if (state.busy) return state.canSend ? "send" : "stop";
	if (state.canSend) return "send";
	if (state.nextProblem) return "next";
	return "none";
}

/**
 * Session composer with local keystroke state. The owning Chat keeps the
 * current draft in a ref for send/dictation, so typing doesn't rerender the
 * transcript; revision signals explicit parent-driven draft resets.
 */
export function ChatSessionComposer({
	busy,
	value,
	revision,
	onChange,
	onSend,
	onStop,
	sendAllowed,
	dictationActive,
	mobileDictation,
	photos,
	autoFocus,
	inputRef,
	onEscape,
	placeholder,
	nextProblem,
	onNext,
	pendingInput = false,
}: {
	busy: boolean;
	value: string;
	revision: number;
	onChange: (value: string) => void;
	onSend: () => void;
	onStop: () => void;
	sendAllowed: boolean;
	dictationActive: boolean;
	mobileDictation?: React.ReactNode;
	photos?: MobilePhotos;
	autoFocus?: boolean;
	inputRef?: React.RefObject<HTMLDivElement | null>;
	onEscape?: () => void;
	placeholder?: string;
	nextProblem?: boolean;
	onNext?: () => void;
	pendingInput?: boolean;
}) {
	const tr = useTranslate();
	const [draft, setDraft] = useState(value);
	useLayoutEffect(() => { setDraft(value); }, [revision, value]);
	const canSend = sendAllowed && (draft.trim().length > 0 || dictationActive || pendingInput || Boolean(photos?.images.length));
	const applyDraft = useCallback((next: string) => {
		setDraft(next);
		onChange(next);
	}, [onChange]);

	return (
		<Composer
			busy={busy}
			value={draft}
			onChange={applyDraft}
			onSend={onSend}
			onStop={onStop}
			canSend={canSend}
			mobileDictation={mobileDictation}
			dictationActive={dictationActive}
			photos={photos}
			autoFocus={autoFocus}
			inputRef={inputRef}
			onEscape={onEscape}
			placeholder={tr(placeholder)}
			nextProblem={nextProblem}
			onNext={onNext}
		/>
	);
}

export function Composer({
	busy,
	value,
	onChange,
	onSend,
	onStop,
	canSend,
	autoFocus,
	inputRef,
	onEscape,
	placeholder = "Ask, answer, or steer the lesson…",
	nextProblem = false,
	onNext,
	defaultDropTarget = true,
	fileInsertion = true,
	mobileDictation,
	dictationActive = false,
	photos,
	photosLocked = false,
}: {
	busy: boolean;
	value: string;
	onChange: (v: string) => void;
	onSend: () => void;
	onStop: () => void;
	canSend: boolean;
	autoFocus?: boolean;
	/** The page's handle to the textarea — the dictation-end focus (owner,
	 *  2026-10-01): a run ending hands the cursor to the bare composer. */
	inputRef?: React.RefObject<HTMLDivElement | null>;
	/** Escape while a dictation runs stops it (STT wave, 2026-09-17). No-op
	 *  when absent — Esc otherwise means nothing in the composer. */
	onEscape?: () => void;
	/** The textarea's placeholder (owner refinement round, 2026-09-24):
	 *  active sessions read "Ask, answer, or steer the lesson…"; the fresh
	 *  new-session page asks the graph view's opening question instead. */
	placeholder?: string;
	/** The practice pause is live (owner round 16): Enter on the empty
	 *  composer fires the next-problem signal instead of doing nothing —
	 *  the keyboard-first move-on. */
	nextProblem?: boolean;
	/** The signal's dispatcher (send({type:"next"})) — the chip and the
	 *  empty-Enter share it. */
	onNext?: () => void;
	/** Neutral plugin composers opt out without changing core defaults. */
	defaultDropTarget?: boolean;
	fileInsertion?: boolean;
	/** Mobile chat owns its mic inside the row instead of the stats strip. */
	mobileDictation?: React.ReactNode;
	dictationActive?: boolean;
	photos?: MobilePhotos;
	photosLocked?: boolean;
}) {
	const tr = useTranslate();
	const controller = useOptionalInteractionLayers();
	const act = () => {
		const action = enterAction({ busy, canSend, nextProblem });
		if (photos?.isBusy() && action !== "stop") return;
		if (action === "stop") onStop();
		else if (action === "send") onSend();
		else if (action === "next") onNext?.();
	};
	const ownInputRef = useRef<HTMLDivElement>(null);
	const editorRef = inputRef ?? ownInputRef;
	const compact = Boolean(mobileDictation);
	// A partial transcript must not replace the only way to stop recording.
	// During generation the touch control stops; Enter still steers via act().
	const empty = !canSend && !value.trim() && !photos?.images.length;
	const showMic = compact && (dictationActive || (!busy && !nextProblem && empty));
	const showStop = busy && (compact || !canSend);
	const showNext = nextProblem && !busy && (compact ? empty : !canSend);
	return (
		<form noValidate
			data-testid="composer"
			data-mobile-composer={compact ? "" : undefined}
			className={cn("flex items-end p-1.5", compact ? "gap-0.5" : "gap-1.5", photos && "flex-wrap")}
			onSubmit={(e) => {
				e.preventDefault();
				act();
			}}
		>
			{photos && <MobilePhotoPreview photos={photos} locked={photosLocked} />}
			{compact && photos && <MobilePhotoPicker photos={photos} locked={photosLocked} />}
			<PathInput
				ref={editorRef}
				value={value}
				onValueChange={onChange}
				defaultDropTarget={defaultDropTarget}
				fileInsertion={fileInsertion}
				onKeyDown={(e) => {
					if (composingQuestionKey(e) || !isInteractionScopeEligible(e.currentTarget, controller)) return;
					// Esc ends dictation before anything else Esc might someday mean
					// here (the dictate decisions: click-again or Esc to stop).
					// stopPropagation claims the Esc (keyboard wave A): the
					// window-level chain must not also abort a turn under us.
					if (e.key === "Escape" && onEscape) {
						controller?.claimEscape(e);
						e.preventDefault();
						e.stopPropagation();
						onEscape();
						return;
					}
					// Chat convention: Enter sends, Shift+Enter is a newline.
					// ⌘/Ctrl+Enter also sends — the universal submit shortcut
					// across every input in the app (thinking field, answers).
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
						e.preventDefault();
						act();
					}
				}}
				aria-label={tr(placeholder)}
				placeholder={compact ? tr("Message…") : tr(placeholder)}
				autoFocus={autoFocus}
				className={cn(
					"field-sizing-content lh-input flex-1 resize-none bg-transparent outline-none placeholder:text-muted-foreground",
					compact ? "max-h-[calc(4lh+1.5rem)] min-h-11 px-1 py-3" : "max-h-48 min-h-10 px-2.5 py-2",
				)}
			/>
			{!compact && <AttachFilesButton editorRef={editorRef} />}
			{/* On desktop, typing during generation changes Stop to Send
				 for click-to-steer. Mobile keeps the Stop button even with
				 a draft, unless the active microphone owns that control.

				 THE NEXT MORPH (owner round 16 refinement, 2026-10-06): an
				 empty composer in the practice pause morphs the button into
				 a wide green NEXT PROBLEM — the affordance IS the button
				 (click and Enter share one lane), and typing anything
				 returns the regular send. The green is the app's correct-
				 answer register (answered-card's success token). */}
				{showMic ? mobileDictation : showNext ? (
					<button
						type="submit"
						data-testid="next-problem-button"
						disabled={photos?.busy}
						aria-label={tr("Next problem")}
						className={cn(
							"flex shrink-0 items-center justify-center gap-1.5 rounded-[10px] bg-success font-ui text-xs font-medium uppercase tracking-wide text-background transition-colors hover:bg-success/85",
							compact ? "size-11" : "h-10 px-4 max-[928px]:min-h-11",
						)}
					>
						{!compact && <UiText text={"Next problem"} />}<ArrowRightIcon className={compact ? "size-5" : "size-4"} />
					</button>
				) : (
					<button
						type={compact && showStop ? "button" : "submit"}
						onClick={compact && showStop ? onStop : undefined}
						aria-label={tr(showStop ? "Stop" : "Send")}
						disabled={!showStop && (!canSend || photos?.busy)}
						className={cn(
							"flex size-10 shrink-0 items-center justify-center rounded-[10px] transition-colors max-[928px]:size-11",
							showStop
								? "bg-secondary text-foreground hover:bg-accent"
								: "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40",
						)}
					>
						{showStop ? <SquareIcon className="size-4" /> : compact ? <ArrowUpIcon className="size-5" /> : <CornerDownLeftIcon className="size-5" />}
					</button>
				)}
		</form>
	);
}
