/** Private coach state for a single profile. Mutations are synchronous so the
 * scheduler and request handlers can reserve budget in the same process. */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { CoachExercise, CoachFeedback } from "../core/coach.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_EXERCISES = 20_000;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/).refine(key => !Object.hasOwn(Object.prototype, key));
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const counter = z.int().nonnegative();
const text = (max: number) => z.string().min(1).max(max).regex(/\S/);
const exercise: z.ZodType<CoachExercise> = z.strictObject({
	id, cardId: id, notion: text(500),
	kind: z.enum(["quiz", "cloze", "open", "code", "scenario", "explain", "diagram", "practice"]),
	prompt: text(1200), choices: z.array(text(300)).min(2).max(5).optional(),
	hint: text(300), solution: text(1200), explanation: text(1000),
	createdAt: counter, diagram: text(1000).optional(),
}).refine(item => (item.kind === "quiz") === !!item.choices && (item.kind === "diagram") === !!item.diagram);
const feedback: z.ZodType<CoachFeedback> = z.strictObject({
	attempt: z.strictObject({
		exerciseId: id, cardId: id, at: counter,
		result: z.enum(["correct", "incorrect", "partial", "ungraded"]), assisted: z.boolean(),
	}),
	solution: text(1200), explanation: text(1000), feedback: z.string().max(800),
});

// Each answer receipt contains a digest only. The original submission is not
// needed to replay feedback, and must never be serialized into this file.
const ledger = z.strictObject({
	version: z.literal(1),
	exercises: z.array(exercise).max(MAX_EXERCISES),
	feedback: z.array(feedback).max(MAX_EXERCISES),
	sources: z.record(id, digest), answers: z.record(id, digest),
	assessedContent: z.record(id, digest).default(() => ({})),
	deferred: z.record(id, counter).default(() => ({})),
	nextLesson: text(500).nullable(), lessonSources: z.array(id).max(MAX_EXERCISES),
	budget: z.strictObject({ day: z.union([z.literal(""), z.iso.date()]), used: counter, graded: counter }),
	pending: z.boolean(), nextRun: counter, failures: counter,
}).refine(state => {
	const known = new Map(state.exercises.map(item => [item.id, item.cardId]));
	if (known.size !== state.exercises.length || known.size !== Object.keys(state.sources).length ||
		!state.exercises.every(item => Object.hasOwn(state.sources, item.id)) ||
		!state.lessonSources.every(key => known.has(key))) return false;
	const receipts = new Set(Object.keys(state.answers));
	if (!Object.keys(state.assessedContent).every(key => receipts.has(key))) return false;
	return receipts.size === state.feedback.length && state.feedback.every(({ attempt }) =>
		known.get(attempt.exerciseId) === attempt.cardId && receipts.delete(attempt.exerciseId));
});
export type CoachState = z.infer<typeof ledger>;

function empty(): CoachState {
	return {
		version: 1, exercises: [], feedback: [], sources: {}, answers: {}, assessedContent: {}, deferred: {},
		nextLesson: null, lessonSources: [], budget: { day: "", used: 0, graded: 0 },
		pending: false, nextRun: 0, failures: 0,
	};
}

export function createCoachStore(directory: string) {
	const file = path.join(/* turbopackIgnore: true */ directory, "coach.json");
	function read(): CoachState {
		const dir = fs.lstatSync(/* turbopackIgnore: true */ directory, { throwIfNoEntry: false });
		if (!dir) return empty();
		if (!dir.isDirectory()) throw new Error("Unsafe coach directory");
		let fd: number;
		try {
			fd = fs.openSync(/* turbopackIgnore: true */ file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty();
			throw error;
		}
		try {
			const stat = fs.fstatSync(fd);
			if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > MAX_BYTES)
				throw new Error("Unsafe coach ledger");
			return ledger.parse(JSON.parse(fs.readFileSync(fd, "utf8")));
		} catch {
			// A parse exception may contain excerpts of the private file.
			throw new Error("Cannot read coach ledger");
		} finally { fs.closeSync(fd); }
	}
	function update(change: (state: CoachState) => void): void {
		const state = read();
		change(state);
		const checked = ledger.safeParse(state);
		if (!checked.success) throw new Error("Invalid coach state");
		const content = JSON.stringify(checked.data);
		if (Buffer.byteLength(content) > MAX_BYTES) throw new Error("Coach ledger full");
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		writeFileAtomicSync(file, content, { mode: 0o600 });
	}
	return { read, update };
}
