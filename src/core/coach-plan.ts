import type { CoachAttempt, CoachCard, CoachConcept, CoachExercise, CoachPlan, CoachTask } from "./coach.ts";

interface CoachPlanInput {
	cards: CoachCard[];
	attempts: CoachAttempt[];
	exercises: CoachExercise[];
	now: number;
	due: number;
	newAvailable: number;
	preparing: boolean;
	nextLesson: string | null;
}

// Scheduling heuristics for application exercises only. The caller supplies
// the native Flashcards counts, which never count as evidence of understanding.
const DAY = 86_400_000;
const MAX_TASKS = 3;
const key = (name: string) => name.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();

type Group = {
	cards: CoachCard[];
	attempts: CoachAttempt[];
	related: Set<string>;
};

function project(group: Group, exercises: Map<string, CoachExercise>): CoachConcept {
	const { cards, attempts, related } = group;
	const first = cards[0]!;
	const concept: CoachConcept = {
		name: first.notion, cardIds: cards.map(c => c.id), related: [...related],
		level: "new", attempts: attempts.length, independent: 0, lastAt: null, nextAt: first.recordedAt,
	};
	// A correction in a new lesson is a reason to practice. It does not get
	// counted as a scored attempt and cannot erase past independent successes.
	const errorAt = cards.reduce((at, c) => c.error ? Math.max(at, c.recordedAt) : at, -Infinity);
	const successes = new Map<string, number>();
	for (const attempt of attempts) {
		concept.lastAt = attempt.at;
		if (attempt.result === "ungraded") continue;
		const independent = attempt.result === "correct" && !attempt.assisted;
		if (independent) concept.independent++;
		if (attempt.at < errorAt) continue;
		if (!independent) {
			successes.clear();
			concept.level = attempt.result === "correct" ? "developing" : "fragile";
			concept.nextAt = attempt.at + DAY;
			continue;
		}
		// Different ids can represent the same prompt. A repeat can't confirm
		// durable transfer, even on a later day. Historical attempts outlive
		// the exercise cache, so use the id if its prompt is no longer present.
		const exercise = exercises.get(attempt.exerciseId);
		const identity = exercise ? "prompt:" + key(exercise.prompt) : "id:" + attempt.exerciseId;
		if (!successes.has(identity)) successes.set(identity, attempt.at);
		if (concept.level !== "solid") {
			const confirmed = [...successes].some(([other, at]) => other !== identity && attempt.at - at >= DAY);
			concept.level = confirmed ? "solid" : "developing";
		}
		concept.nextAt = attempt.at + (concept.level === "solid" ? 7 : 3) * DAY;
	}
	if (concept.level === "new" && Number.isFinite(errorAt)) {
		concept.level = "fragile";
		concept.nextAt = errorAt;
	}
	return concept;
}

// The same notion can be present in several courses. If an exercise in one
// of them was difficult, prefer a variant grounded in that particular card.
function chooseExercise(group: Group, available: Map<string, CoachExercise>) {
	const last = group.attempts.findLast(a => a.result !== "ungraded");
	let focus = last?.result === "correct" && !last.assisted ? undefined : last?.cardId;
	let latest = last?.at ?? -Infinity;
	let fallback: CoachExercise | undefined;
	for (const card of group.cards) {
		if (card.error && card.recordedAt > latest) {
			latest = card.recordedAt;
			focus = card.id;
		}
		const exercise = available.get(card.id);
		if (exercise && (!fallback || exercise.createdAt > fallback.createdAt)) fallback = exercise;
	}
	return focus ? available.get(focus) ?? fallback : fallback;
}

function publicTask(exercise: CoachExercise, notion: string): CoachTask {
	// This is an API boundary. Do not spread an exercise or its private rubric.
	const { id, cardId, kind, prompt, hint, createdAt, diagram, choices } = exercise;
	return { id, cardId, notion, kind, prompt, hint, createdAt,
		...(diagram !== undefined && { diagram }), ...(choices && { choices: [...choices] }) };
}

/** Rebuild as of a given instant from live cards and the learner's own
 * attempts. The projection has no clock, storage or inference dependency. */
export function buildCoachPlan(input: CoachPlanInput): CoachPlan {
	const { now, due, newAvailable, preparing, nextLesson } = input;
	const groups = new Map<string, Group>();
	const byCard = new Map<string, Group>();
	const bySource = new Map<string, Set<Group>>();
	for (const card of input.cards) {
		if (!(card.recordedAt <= now) || byCard.has(card.id)) continue;
		const name = key(card.notion);
		if (!name) continue;
		const group: Group = groups.get(name) ?? { cards: [], attempts: [], related: new Set<string>() };
		groups.set(name, group);
		group.cards.push(card);
		byCard.set(card.id, group);
		// Only co-taught notions have a supported relationship. Reusing the
		// same notion in another course brings these links across courses.
		const source = JSON.stringify([card.chatId, card.messageId]);
		const peers = bySource.get(source) ?? new Set<Group>();
		if (!peers.has(group)) {
			for (const peer of peers) {
				peer.related.add(group.cards[0]!.notion);
				group.related.add(peer.cards[0]!.notion);
			}
			peers.add(group);
			bySource.set(source, peers);
		}
	}
	const exercises = new Map(input.exercises.filter(e => e.createdAt <= now).map(e => [e.id, e]));
	const used = new Set<string>();
	for (const attempt of input.attempts.filter(a => a.at <= now).sort((a, b) => a.at - b.at)) {
		const group = byCard.get(attempt.cardId), exercise = exercises.get(attempt.exerciseId);
		if (!group || used.has(attempt.exerciseId)) continue;
		if (exercise && (exercise.cardId !== attempt.cardId || exercise.createdAt > attempt.at)) continue;
		used.add(attempt.exerciseId);
		group.attempts.push(attempt);
	}
	const concepts = [...groups.values()].map(group => project(group, exercises));
	const rank = (c: CoachConcept) => c.nextAt > now ? 2 : c.level === "fragile" ? 0 : 1;
	concepts.sort((a, b) => rank(a) - rank(b) || a.nextAt - b.nextAt || a.name.localeCompare(b.name, "fr"));
	const available = new Map<string, CoachExercise>();
	for (const exercise of exercises.values()) {
		if (used.has(exercise.id)) continue;
		const current = available.get(exercise.cardId);
		if (!current || exercise.createdAt > current.createdAt) available.set(exercise.cardId, exercise);
	}
	const tasks: CoachTask[] = [];
	for (const concept of concepts) {
		if (tasks.length === MAX_TASKS || concept.nextAt > now) break;
		const exercise = chooseExercise(groups.get(key(concept.name))!, available);
		if (exercise) tasks.push(publicTask(exercise, concept.name));
	}
	const minutes = (due + newAvailable > 0 ? 3 : 0) + tasks.reduce((n, t) =>
		n + (t.kind === "quiz" || t.kind === "cloze" ? 1 : 2), 0);
	return { concepts, tasks, due, newAvailable, preparing, nextLesson, minutes,
		mistakes: concepts.filter(c => c.level === "fragile").length };
}
