import { randomUUID } from "node:crypto";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { coachCheckContext, coachDraftContext, coachGradeContext, readCoachCheck, readCoachDraft, readCoachGrade } from "../../agent/coach.ts";
import type { CoachAttempt, CoachCard, CoachExercise } from "../../core/coach.ts";
import { createStudyReminderAuthorityReader } from "../study-reminders/authority.ts";
import { createStudyModelSession, type MicroAnalysisDependencies } from "./micro-analysis.ts";
import { isMicroReviewEnabled, onMicroReviewDisabled } from "./micro-preferences.ts";

interface CoachDependencies extends MicroAnalysisDependencies {
	enabled(): boolean;
	authority?(): string | null;
	onDisabled?(listener: () => void): () => void;
}
type SessionSubmit = ReturnType<typeof createStudyModelSession>["submit"];
type Submit = (context: Parameters<SessionSubmit>[0], timeoutMs?: number) => ReturnType<SessionSubmit>;

const account = createStudyReminderAuthorityReader();
export function coachAuthority() {
	if (process.env.LH_ACCOUNT_ID === undefined && process.env.LH_ACCOUNT_AUTHORITY_FILE === undefined) return "local";
	return account()?.authorityHash ?? null;
}

export function createCoachModels(deps: CoachDependencies) {
	const authority = deps.authority ?? coachAuthority;
	/** An opt-out cancels both the current transport and the complete job, even
	 * if the learner subsequently re-enables it while a call is settling. */
	async function run<T>(signal: AbortSignal, job: (submit: Submit) => Promise<T>) {
		const owner = authority();
		const revoked = new AbortController();
		const unsubscribe = deps.onDisabled?.(() => revoked.abort());
		const combined = AbortSignal.any([signal, revoked.signal]);
		function check() {
			combined.throwIfAborted();
			if (!owner || authority() !== owner) throw new Error("authority_unavailable");
			if (!deps.enabled()) throw new Error("automation_disabled");
		}
		try {
			check();
			const session = createStudyModelSession(deps, check);
			const result = await job(async (context, timeoutMs) => {
				check();
				const output = await session.submit(context, combined, timeoutMs);
				check();
				return output;
			});
			check();
			return result;
		} finally { unsubscribe?.(); }
	}

	async function prepareCoachExercises(cards: CoachCard[], attempts: CoachAttempt[], signal: AbortSignal, previous: readonly CoachExercise[] = []) {
		signal.throwIfAborted();
		if (!cards.length) return { exercises: [], nextLesson: null };
		if (cards.length > 6 || new Set(cards.map(c => c.id)).size !== cards.length ||
			cards.some(c => !c.id || !c.notion.trim() || c.notion.length > 500 || !c.question.trim() || !c.answer.trim()))
			throw new Error("coach_invalid_sources");
		const sources = cards.map(c => ({ ...c }));
		return run(signal, async submit => {
			const draft = readCoachDraft(await submit(coachDraftContext(sources, attempts, previous)), sources, previous);
			if (!draft.exercises.length && !draft.nextLesson) return { exercises: [], nextLesson: null };
			const verdict = readCoachCheck(await submit(coachCheckContext(sources, draft)), draft);
			const createdAt = Date.now();
			const exercises = verdict.exercises.map(({ source, ...content }) => ({
				...content, id: randomUUID(), cardId: sources[source]!.id, notion: sources[source]!.notion, createdAt,
			}));
			return { exercises, nextLesson: verdict.nextLesson };
		});
	}

	async function gradeCoachAnswer(exercise: CoachExercise, answer: string, signal: AbortSignal) {
		if (exercise.kind === "quiz" || !answer.trim() || answer.length > 4000) throw new Error("coach_invalid_answer");
		return run(signal, async submit => readCoachGrade(await submit(coachGradeContext(exercise, answer), 15_000), answer));
	}
	return { prepareCoachExercises, gradeCoachAnswer };
}

export const { prepareCoachExercises, gradeCoachAnswer } = createCoachModels({
	directory: path.join(/* turbopackIgnore: true */ PATHS.data, "study", "generation"),
	enabled: isMicroReviewEnabled, onDisabled: onMicroReviewDisabled,
});
