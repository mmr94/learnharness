import { createHash } from "node:crypto";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import type { CoachCard, CoachExercise, CoachFeedback, CoachPlan } from "../../core/coach.ts";
import { buildCoachPlan } from "../../core/coach-plan.ts";
import { emit, subscribe } from "../../core/events.ts";
import { StudyDomainError } from "../../core/study.ts";
import { createCoachStore, type CoachState } from "../../store/coach.ts";
import { coachAuthority, gradeCoachAnswer, prepareCoachExercises } from "./coach-models.ts";
import { createFlashcardsAdapter } from "./flashcards.ts";
import { isMicroReviewEnabled, onMicroReviewDisabled } from "./micro-preferences.ts";
import { microReviewNotions } from "./micro-queue.ts";

const DAY = 86_400_000;
const HOUR = DAY / 24;
const MAX_BATCHES = 4;
const MAX_GRADES = 12;
const hash = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const source = (c: CoachCard) => hash(c.id, c.notion, c.question, c.answer, c.chatId, c.messageId, c.error);
const content = (c: CoachCard) => hash(c.id, c.notion, c.question, c.answer);
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const tomorrow = (at: number) => (Math.floor(at / DAY) + 1) * DAY;
type Answer = { exerciseId: string; answer: string; assisted: boolean };
interface Dependencies {
	directory: string;
	now?: () => number;
	enabled: () => boolean;
	authority?: () => string | null;
	cards: () => Promise<CoachCard[]>;
	readiness: () => Promise<{ duePropositions: number; newAvailable: number }>;
	prepare: (...args: Parameters<typeof prepareCoachExercises>) => Promise<{ exercises: CoachExercise[]; nextLesson: string | null }>;
	grade: typeof gradeCoachAnswer;
}

// Only retain scores and prompt identity across repeated observations of
// unchanged cards. Serving a lesson, exercise or receipt requires exact evidence.
function project(state: CoachState, cards: CoachCard[], now: number, due = 0, newAvailable = 0, preparing = false) {
	const digests = new Map(cards.map(c => [c.id, source(c)]));
	const exercises = state.exercises.filter(e => digests.get(e.cardId) === state.sources[e.id]);
	const ids = new Set(exercises.map(e => e.id));
	const contents = new Map(cards.map(c => [c.id, content(c)]));
	const attempts = state.feedback.map(f => f.attempt).filter(a =>
		ids.has(a.exerciseId) || (contents.has(a.cardId) && contents.get(a.cardId) === state.assessedContent[a.exerciseId]));
	const scored = new Set(attempts.filter(a => a.at <= now).map(a => a.exerciseId));
	const planningExercises = state.exercises.filter(e => ids.has(e.id) || scored.has(e.id));
	const nextLesson = state.lessonSources.length && state.lessonSources.every(id => ids.has(id)) ? state.nextLesson : null;
	const plan = buildCoachPlan({ cards, exercises: planningExercises, attempts, now, nextLesson, preparing, due, newAvailable });
	return { plan, digests, exercises, attempts };
}

export function createCoachRuntime(deps: Dependencies) {
	const store = createCoachStore(deps.directory);
	const now = deps.now ?? Date.now;
	const authority = deps.authority ?? (() => "local");
	let started = false, requested = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void> | undefined;
	let controller = new AbortController();
	const grading = new Map<string, { digest: string; promise: Promise<CoachFeedback> }>();

	// Charge the reservation before dispatch, including failed calls and
	// interrupted jobs. A restart cannot reset or double-spend today's budget.
	function reserve(kind: "used" | "graded", cards: CoachCard[] = []) {
		let ok = false;
		store.update(s => {
			const day = utcDay(now());
			if (s.budget.day > day) return;
			if (s.budget.day !== day) s.budget = { day, used: 0, graded: 0 };
			if (s.budget[kind] >= (kind === "used" ? MAX_BATCHES : MAX_GRADES)) return;
			s.budget[kind]++;
			if (kind === "used") {
				s.pending = true;
				// Cool down skipped or interrupted sources before the next
				// dispatch. Other cards get a turn even after a restart.
				for (const [id, until] of Object.entries(s.deferred)) if (until <= now()) delete s.deferred[id];
				for (const card of cards) s.deferred[card.id] = now() + HOUR;
			}
			ok = true;
		});
		return ok;
	}
	function schedule(at: number) {
		clearTimeout(timer);
		if (!started || !at || !deps.enabled()) return;
		timer = setTimeout(() => {
			void drain().catch(() => console.warn("[study] Exercise preparation unavailable."));
		}, Math.max(0, Math.min(DAY, at - now()))).unref();
	}
	function request() {
		if (!deps.enabled()) return;
		if (running) { requested = true; return; }
		schedule(now() + 100);
	}
	function start() {
		if (started) return;
		started = true;
		if (!deps.enabled()) return;
		const state = store.read();
		// Reconcile completed cards even when a crash preceded the wake-up.
		schedule(state.failures && !state.pending ? state.nextRun : now() + 100);
	}
	function cancel() {
		clearTimeout(timer);
		requested = false;
		controller.abort();
		controller = new AbortController();
		const state = store.read();
		if (state.pending || state.nextRun) store.update(s => { s.pending = false; s.nextRun = 0; s.failures = 0; });
	}

	async function prepare(signal: AbortSignal) {
		if (!deps.enabled() || signal.aborted) return;
		const owner = authority();
		if (!owner) throw new Error("Coach account unavailable.");
		const current = () => {
			if (signal.aborted || !deps.enabled()) return false;
			if (authority() !== owner) throw new Error("Coach account changed.");
			return true;
		};
		const cards = await deps.cards();
		if (!current()) return;
		const state = store.read();
		const { plan, digests, attempts, exercises } = project(state, cards, now());
		const queued = new Set(exercises.filter(e => !state.answers[e.id]).map(e => e.cardId));
		const byId = new Map(cards.map(c => [c.id, c]));
		const batch: CoachCard[] = [];
		let wake = Infinity;
		for (const concept of plan.concepts) {
			if (concept.cardIds.some(id => queued.has(id))) continue;
			// Prepare a fresh variation immediately after a mistake. For
			// successful attempts, wait until the day preceding the next test.
			const last = attempts.findLast(a => concept.cardIds.includes(a.cardId));
			const correction = concept.cardIds.map(id => byId.get(id)).find(c => c?.error && c.recordedAt > (last?.at ?? -1));
			const card = correction ?? byId.get(last?.cardId ?? concept.cardIds[0]!);
			if (!card) continue;
			const at = Math.max(concept.nextAt - DAY, state.deferred[card.id] ?? 0,
				!correction && last?.result === "ungraded" ? last.at + DAY : 0);
			if (at > now()) { wake = Math.min(wake, at); continue; }
			if (batch.length >= 3) { wake = Math.min(wake, now() + 60_000); break; }
			batch.push(card);
		}
		if (!batch.length) {
			const next = Number.isFinite(wake) ? wake : 0;
			if (state.pending || state.failures || state.nextRun !== next) store.update(s => {
				s.pending = false; s.failures = 0; s.nextRun = next;
			});
			schedule(next);
			return;
		}
		if (!current()) return;
		if (!reserve("used", batch)) {
			const next = tomorrow(now());
			store.update(s => { s.pending = false; s.nextRun = next; });
			schedule(next);
			return;
		}
		const selected = new Set(batch.map(c => c.id));
		const prepared = await deps.prepare(batch, attempts.filter(a => selected.has(a.cardId)).slice(-24), signal,
			exercises.filter(e => selected.has(e.cardId)));
		if (!current()) return;
		const live = new Map((await deps.cards()).map(c => [c.id, source(c)]));
		if (!current()) return;
		if (batch.some(c => live.get(c.id) !== digests.get(c.id))) { requested = true; return; }
		const seen = new Set<string>();
		const fresh = prepared.exercises.filter(e => {
			if (!selected.has(e.cardId) || seen.has(e.cardId) || e.notion !== byId.get(e.cardId)?.notion) return false;
			seen.add(e.cardId);
			return true;
		});
		if (!fresh.length) throw new Error("No verified exercise");
		if (fresh.length < batch.length) wake = Math.min(wake, now() + HOUR);
		const next = Number.isFinite(wake) ? wake : 0;
		store.update(s => {
			for (const exercise of fresh) {
				delete s.deferred[exercise.cardId];
				s.sources[exercise.id] = digests.get(exercise.cardId)!;
				s.exercises.push(exercise);
			}
			s.nextLesson = prepared.nextLesson;
			s.lessonSources = fresh.map(e => e.id);
			s.pending = false; s.failures = 0; s.nextRun = next;
		});
		schedule(next);
	}
	function drain() {
		if (running) return running;
		const signal = controller.signal;
		running = prepare(signal).catch(() => {
			if (signal.aborted || !deps.enabled()) return;
			store.update(s => {
				s.pending = false;
				s.failures++;
				s.nextRun = s.failures >= 3 ? tomorrow(now()) : now() + 60_000 * (s.failures === 1 ? 1 : 5);
			});
			schedule(store.read().nextRun);
		}).finally(() => {
			running = undefined;
			if (requested) { requested = false; request(); }
			emit("study-changed", { area: "reviews" });
		});
		return running;
	}
	async function getCoachPlan(): Promise<CoachPlan> {
		const [cards, readiness] = await Promise.all([deps.cards(), deps.readiness()]);
		return project(store.read(), cards, now(), readiness.duePropositions, readiness.newAvailable,
			Boolean(running) && deps.enabled()).plan;
	}
	async function getCoachReminder() {
		if (!deps.enabled()) return null;
		const cards = await deps.cards();
		const first = project(store.read(), cards, now()).plan.tasks[0];
		return first && deps.enabled() ? { notion: first.notion } : null;
	}
	async function getCoachContinuity() {
		if (!deps.enabled()) return [];
		const cards = await deps.cards();
		const chats = new Map(cards.map(c => [c.id, c.chatId]));
		const { plan } = project(store.read(), cards, now());
		if (!deps.enabled()) return [];
		return plan.concepts.map(c => ({ ...c, chatIds: [...new Set(c.cardIds.map(id => chats.get(id)!))] }));
	}
	async function evaluate(input: Answer, digest: string): Promise<CoachFeedback> {
		const { exerciseId, assisted, answer } = input;
		const owner = authority();
		if (!owner) throw new StudyDomainError("storage_unavailable", "Account unavailable.");
		const cards = await deps.cards();
		const state = store.read();
		const { exercises, plan } = project(state, cards, now());
		const exercise = exercises.find(e => e.id === exerciseId);
		if (!exercise) throw new StudyDomainError("not_found", "Exercise unavailable.");
		const receipt = state.feedback.find(f => f.attempt.exerciseId === exerciseId);
		if (receipt && state.answers[exerciseId] === digest) return receipt;
		if (receipt || !plan.tasks.some(t => t.id === exerciseId)) throw new StudyDomainError("conflict", "Exercise changed.");
		const { solution, explanation, cardId } = exercise;
		let grade: Pick<CoachFeedback, "feedback"> & Pick<CoachFeedback["attempt"], "result"> = { result: "ungraded", feedback: "" };
		const signal = controller.signal;
		if (exercise.kind === "quiz") {
			if (!exercise.choices?.includes(answer)) throw new StudyDomainError("invalid_input", "Select an existing answer.");
			grade.result = answer === solution ? "correct" : "incorrect";
		} else if (deps.enabled() && owner === authority() && reserve("graded")) {
			try {
				const result = await deps.grade(exercise, answer, signal);
				if (!signal.aborted && deps.enabled()) grade = result;
			} catch { /* The learner still gets the verified worked solution. */ }
		}
		const current = (await deps.cards()).find(c => c.id === cardId);
		if (!current || source(current) !== state.sources[exerciseId] || authority() !== owner)
			throw new StudyDomainError("source_stale", "Exercise source changed.");
		const feedback: CoachFeedback = {
			attempt: { exerciseId, cardId, assisted, result: grade.result, at: now() },
			feedback: grade.feedback, solution, explanation,
		};
		store.update(s => {
			s.feedback.push(feedback);
			s.answers[exerciseId] = digest;
			s.assessedContent[exerciseId] = content(current);
		});
		request();
		return feedback;
	}
	async function submitCoachAnswer(input: Answer) {
		if (!input.answer.trim() || input.answer.length > 4000 || typeof input.assisted !== "boolean")
			throw new StudyDomainError("invalid_input", "Check the answer.");
		const digest = hash(input.answer, input.assisted);
		const prior = grading.get(input.exerciseId);
		if (prior) {
			if (prior.digest !== digest) throw new StudyDomainError("conflict", "Answer already submitted.");
			return prior.promise;
		}
		const promise = evaluate(input, digest).finally(() => grading.delete(input.exerciseId));
		grading.set(input.exerciseId, { digest, promise });
		return promise;
	}
	return { start, cancel, request, drain, getCoachPlan, getCoachReminder, getCoachContinuity, submitCoachAnswer };
}

function runtime() {
	const shared = globalThis as typeof globalThis & { __lhCoach?: { directory: string; service: ReturnType<typeof createCoachRuntime> } };
	const directory = path.join(/* turbopackIgnore: true */ PATHS.data, "study");
	if (shared.__lhCoach?.directory !== directory) {
		const flashcards = createFlashcardsAdapter();
		const service = createCoachRuntime({
			directory, enabled: isMicroReviewEnabled, cards: microReviewNotions,
			authority: coachAuthority,
			readiness: () => flashcards.readiness(), prepare: prepareCoachExercises, grade: gradeCoachAnswer,
		});
		onMicroReviewDisabled(service.cancel);
		subscribe(event => {
			// A paused profile may have pending work from before opt-out.
			if (event.type === "study-changed" && event.area === "preferences" && isMicroReviewEnabled()) service.request();
		});
		shared.__lhCoach = { directory, service };
	}
	return shared.__lhCoach.service;
}
export function startCoach() {
	if (process.env.NEXT_PHASE !== "phase-production-build") runtime().start();
}
export function requestCoachPreparation() {
	if (process.env.NEXT_PHASE !== "phase-production-build") { startCoach(); runtime().request(); }
}
export function getCoachPlan() { return runtime().getCoachPlan(); }
export function getCoachReminder() { return runtime().getCoachReminder(); }
export function getCoachContinuity() { return runtime().getCoachContinuity(); }
export function submitCoachAnswer(input: Answer) { return runtime().submitCoachAnswer(input); }
