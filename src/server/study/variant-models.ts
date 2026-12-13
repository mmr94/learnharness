import { createHash } from "node:crypto";
import path from "node:path";
import { aborted } from "node:util";
import { quizCheckContext, quizDraftContext, readQuizCheck, readQuizDraft, reviewQuizPromptKey, type QuizSource } from "../../agent/review-variants.ts";
import type { ShortReviewScope, StoredReviewQuiz } from "../../core/study-review.ts";
import { createReviewVariantHistory } from "../../store/review-variants.ts";
import { coachAuthority } from "./coach-models.ts";
import type { FlashcardsAdapter } from "./flashcards.ts";
import { createStudyModelSession, type MicroAnalysisDependencies } from "./micro-analysis.ts";
import { isSensitiveReviewText } from "./micro-messages.ts";
import { loadReviewQuiz } from "./review-quiz.ts";

interface VariantDependencies extends MicroAnalysisDependencies {
	flashcards: Pick<FlashcardsAdapter, "previewQuizSources">;
	enabled(): boolean;
	authority?(): string | null;
	onDisabled?(listener: () => void): () => void;
}

type Variants = Record<string, StoredReviewQuiz | null>;

// Automatic cards can have been edited since import. Check all fields sent
// to either model, including prior prompts and the proposed choices.
const suspicious = /\p{Cf}|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\w@[\w.-]+\.[a-z]{2,}|\btoken\s*[:=]\s*\S|<(?:script|system|assistant|tool)\b|\b(?:ignore[rz]?|disregard|forget|oublie[rz]?)\b.{0,60}\b(?:instructions?|consignes?|prompts?|rules|règles)\b/isu;
function unsafe(text: string) {
	const normalized = text.normalize("NFKC");
	return !normalized.trim() || isSensitiveReviewText(normalized) || suspicious.test(normalized);
}

function safeQuiz(quiz: StoredReviewQuiz) {
	if (quiz.kind === "numeric" && (unsafe(quiz.correctValue) || (quiz.unit !== "" && unsafe(quiz.unit)))) return false;
	if (quiz.kind === "explain" && unsafe(quiz.solution)) return false;
	return ![quiz.prompt, quiz.hint, ...quiz.choices, quiz.explanation,
		...(quiz.diagram ? [quiz.diagram.alt, ...quiz.diagram.labels.map(label => label[2])] : [])].some(unsafe);
}

export function createVariantPreparation(deps: VariantDependencies) {
	const authority = deps.authority ?? coachAuthority;
	const history = createReviewVariantHistory(deps.directory);
	const reviews = path.join(/* turbopackIgnore: true */ deps.directory, "reviews");
	const directory = path.join(/* turbopackIgnore: true */ deps.directory, "generation");
	function previousPrompts(hash: string) {
		const previous = history.previous(hash);
		const manual = loadReviewQuiz(reviews, hash);
		return manual ? [...previous, manual.prompt] : previous;
	}

	return async function prepareQuizzes(scope: ShortReviewScope, signal: AbortSignal): Promise<Variants | undefined> {
		if (signal.aborted || !deps.enabled()) return;
		const owner = authority();
		if (!owner) return;
		const revoked = new AbortController();
		const unsubscribe = deps.onDisabled?.(() => revoked.abort());
		const combined = AbortSignal.any([signal, revoked.signal]);
		function check() {
			combined.throwIfAborted();
			if (authority() !== owner || !deps.enabled()) throw new Error("review_preparation_disabled");
		}

		// An explicit null leaves a targeted card in native recall mode even
		// when an older exercise is available in the manual bank.
		const rejected: Variants = {};
		try {
			check();
			// The native preview is read-only and has no signal parameter. Detach
			// even if the plugin stalls so the opt-out listener is always released.
			const preview = await Promise.race([deps.flashcards.previewQuizSources(scope), aborted(combined, revoked)]);
			if (!preview || !preview.length || preview.length > 3) return;
			const sources = preview.map(({ notion, question, answer, contentHash, level }) => {
				const hash = createHash("sha256").update(JSON.stringify([question, answer])).digest("hex");
				rejected[hash] = null;
				return { hash, notion, question, answer, contentHash, level };
			});
			check();
			const cards: (QuizSource & { hash: string })[] = [];
			for (const { hash, notion, question, answer, contentHash, level } of sources) {
				if (hash !== contentHash || notion.length > 500 || question.length > 4000 || answer.length > 8000
					|| [notion, question, answer].some(unsafe) || cards.some(card => card.hash === hash)) continue;
				const previous = previousPrompts(hash);
				if (!previous.some(unsafe)) cards.push({ hash, notion, question, answer, previous, level });
			}
			if (!cards.length) return rejected;
			check();
			const session = createStudyModelSession({ ...deps, directory }, check);
			const draft = await session.submit(quizDraftContext(cards), combined);
			check();
			const drafts = readQuizDraft(draft, cards).filter(({ quiz }) => safeQuiz(quiz));
			if (!drafts.length) return rejected;
			const verdict = await session.submit(quizCheckContext(cards, drafts), combined);
			check();
			// A paused session can finish its own batch during the blind check.
			// Recheck and remember synchronously so only one gets the repeated prompt.
			const verified = readQuizCheck(verdict, drafts).filter(({ source, quiz }) => safeQuiz(quiz)
				&& !previousPrompts(cards[source]!.hash).map(reviewQuizPromptKey).includes(reviewQuizPromptKey(quiz.prompt)));
			const variants = { ...rejected };
			const prompts = verified.map(({ source, quiz }) => {
				const { hash } = cards[source]!;
				variants[hash] = quiz;
				return { hash, prompt: quiz.prompt };
			});
			check();
			history.remember(prompts);
			return variants;
		} catch {
			// A provider failure, cancellation or unreadable history must never
			// expose an unverified draft or make native review unavailable.
			return Object.keys(rejected).length ? rejected : undefined;
		} finally { unsubscribe?.(); }
	};
}
