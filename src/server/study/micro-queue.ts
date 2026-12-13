import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { learnerText } from "../../agent/micro-review.ts";
import { emit } from "../../core/events.ts";
import { createMicroReviewStore, type MicroReviewJob } from "../../store/micro-review.ts";
import { importAutomaticCard, listAutomaticCards } from "./automatic-card-import.ts";
import { analyzeMicroReview, checkMicroReviewAdmission } from "./micro-analysis.ts";
import { coachAuthority } from "./coach-models.ts";
import { microMessages } from "./micro-messages.ts";
import { isMicroReviewEnabled, onMicroReviewDisabled } from "./micro-preferences.ts";

const PAUSE = 120_000;
const RETRIES = [60_000, 300_000];
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
// Match the Flashcards receipt key without collapsing whitespace inside code.
function comparable(value: string) {
	const text = value.replace(/\r\n?/g, "\n");
	return /(?:^|\n)(?: {4}|\t| {0,3}(?:`{3,}|~{3,}))/.test(text) ? text.replace(/^\n+|\n+$/g, "") : text.trim();
}
type Message = NonNullable<ReturnType<typeof microMessages>>[number];
const fingerprint = (chatId: string, m: Message) => hash(chatId, m.id, m.role, m.text);
const size = (message: Message) => Buffer.byteLength(JSON.stringify(message)) + 8;

interface Dependencies {
	directory: string;
	messages: typeof microMessages;
	analyze: typeof analyzeMicroReview;
	admit: typeof checkMicroReviewAdmission;
	publish: typeof importAutomaticCard;
	activeCards: typeof listAutomaticCards;
	enabled: () => boolean;
	authority?: () => string | null;
	afterCards?: () => void;
	now?: () => number;
}

export function createMicroReviewQueue(deps: Dependencies) {
	const store = createMicroReviewStore(deps.directory);
	const now = deps.now ?? Date.now;
	const authority = deps.authority ?? coachAuthority;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let active: AbortController | undefined;
	let running: Promise<void> | undefined;
	let started = false;

	function next() {
		return store.read().jobs.filter(j => !j.waiting && j.attempts <= RETRIES.length).sort((a, b) => a.due - b.due)[0];
	}
	function schedule() {
		if (!started || active) return;
		clearTimeout(timer);
		const job = next();
		if (job) timer = setTimeout(() => {
			void drain().catch(() => console.warn("[study] Unable to process the micro-review queue."));
		}, Math.max(0, Math.min(2_147_483_647, job.due - now()))).unref();
	}
	function cancel() {
		clearTimeout(timer);
		active?.abort();
		if (store.read().jobs.length) store.update(state => { state.jobs = []; });
	}
	function enqueue(chatId: string, fromIndex: number) {
		if (!deps.enabled()) return;
		const account = authority();
		if (!account) return;
		const owner = hash(account);
		const messages = deps.messages(chatId, fromIndex);
		if (!messages?.length) return;
		store.update(state => {
			const seen = new Set([...state.processed, ...state.jobs.flatMap(j => j.sources)]);
			let batch = state.jobs.findLast(j => j.owner === owner && j.chatId === chatId && !j.attempts && !j.drafts && (j.waiting || j.due > now()));
			for (const message of messages) {
				const source = fingerprint(chatId, message);
				if (seen.has(source)) continue;
				seen.add(source);
				const bytes = size(message);
				if (!batch || batch.sources.length >= 64 || batch.bytes + bytes > 128 * 1024) {
					// A full user-only batch can never admit a correction.
					if (batch?.waiting) {
						state.processed.push(...batch.sources);
						state.jobs = state.jobs.filter(j => j !== batch);
					}
					batch = { id: randomUUID(), owner, chatId, fromIndex, sources: [], bytes: 1, attempts: 0, due: 0, waiting: true };
					state.jobs.push(batch);
				}
				if (message.role === "assistant") batch.waiting = false;
				batch.fromIndex = Math.min(batch.fromIndex, fromIndex);
				batch.sources.push(source);
				batch.bytes += bytes;
				batch.due = now() + PAUSE;
			}
			// Even a full batch waits until the learner has stopped for a moment.
			for (const job of state.jobs) if (job.chatId === chatId && job.due > now() && job.attempts === 0) job.due = now() + PAUSE;
		});
		schedule();
	}
	function source(job: MicroReviewJob) {
		const messages = deps.messages(job.chatId, job.fromIndex);
		const expected = new Set(job.sources);
		const selected = messages?.filter(m => expected.has(fingerprint(job.chatId, m))) ?? [];
		return selected.every((m, i) => fingerprint(job.chatId, m) === job.sources[i]) ? selected : [];
	}
	function finish(job: MicroReviewJob, processed: boolean) {
		store.update(state => {
			state.jobs = state.jobs.filter(j => j.id !== job.id);
			if (processed) state.processed.push(...job.sources);
		});
	}
	async function processJob(job: MicroReviewJob, signal: AbortSignal) {
		// A gateway lease can expire while the job is paused, awaiting the
		// model catalog, or loading Flashcards. Never rebind work on restart.
		const check = () => {
			signal.throwIfAborted();
			const account = authority();
			if (!account || hash(account) !== (job.owner ?? hash("local")) || !deps.enabled())
				throw new Error("Micro-review authority unavailable.");
		};
		check();
		const messages = source(job);
		if (messages.length !== job.sources.length) return finish(job, false);
		// A persisted answer may precede the tutor's correction by hours.
		// Hold the unanswered tail until the next successful turn.
		const split = messages.findLastIndex(m => m.role === "assistant") + 1;
		if (split > 0 && split < messages.length) {
			const tail = messages.splice(split);
			const bytes = tail.reduce((sum, m) => sum + size(m), 0);
			const sources = job.sources.splice(split);
			job.bytes -= bytes;
			store.update(state => {
				state.jobs[state.jobs.findIndex(j => j.id === job.id)] = job;
				state.jobs.push({ id: randomUUID(), owner: job.owner, chatId: job.chatId, fromIndex: job.fromIndex, sources,
					bytes: bytes + 1, attempts: 0, due: now(), waiting: true });
			});
		}
		const current = () => {
			signal.throwIfAborted();
			if (!deps.enabled()) { cancel(); return false; }
			check();
			if (source(job).length !== job.sources.length) { finish(job, false); return false; }
			return true;
		};
		if (!job.drafts) {
			const cards = await deps.analyze(messages, signal, check);
			if (!current()) return;
			job.drafts = cards.map(card => {
				if (!messages.some(m => m.id === card.messageId && m.role === "assistant")) throw new Error("Unverified micro-review source");
				return { ...card, id: hash(comparable(card.question), comparable(card.answer)) };
			});
			// Persist the exact model output before the first external side effect.
			store.update(state => { state.jobs.find(j => j.id === job.id)!.drafts = job.drafts; });
		}
		for (const draft of job.drafts) {
			await deps.admit(signal);
			if (!current()) return;
			const { id, notion, question, answer, messageId, error } = draft;
			const { chatId } = job;
			const index = messages.findIndex(m => m.id === messageId && m.role === "assistant");
			const source = job.sources[index];
			const learner = messages.slice(0, index).findLast(m => m.role === "user" &&
				(!draft.errorMessageId || m.id === draft.errorMessageId) && error && learnerText(m.text).includes(error));
			if (!source || (error && !learner)) throw new Error("Unverified micro-review source");
			const observations = store.read().observations;
			if (observations.some(o => o.id === id && o.chatId === chatId && o.messageId === messageId)) continue;
			if (!observations.some(o => o.id === id)) await deps.publish({ id, notion, question, answer, messageId, chatId }, check);
			check();
			store.update(state => {
				state.observations.push({ id, notion, messageId, chatId, recordedAt: now(), source, error,
					errorSource: learner ? fingerprint(chatId, learner) : undefined });
			});
		}
		finish(job, true);
		// The separate coach can reconcile from published cards on restart.
		// A failure there must never replay a completed extraction.
		if (job.drafts.length) deps.afterCards?.();
	}
	async function work() {
		for (;;) {
			if (!deps.enabled()) { cancel(); return; }
			const job = next();
			if (!job || job.due > now()) return;
			active = new AbortController();
			try { await processJob(job, active.signal); }
			catch {
				if (active.signal.aborted) return;
				store.update(state => {
					const failed = state.jobs.find(j => j.id === job.id);
					if (!failed) return;
					failed.due = now() + (RETRIES[failed.attempts] ?? 0);
					failed.attempts++;
				});
			} finally {
				active = undefined;
				emit("study-changed", { chatId: job.chatId, area: "reviews" });
			}
		}
	}
	function drain() {
		// If even recording a failure is impossible (e.g. full disk), do not
		// immediately spin on the same expired timer. Resume on the next turn.
		return running ??= Promise.resolve().then(work).then(schedule).finally(() => { running = undefined; });
	}
	function start() {
		if (started) return;
		if (!deps.enabled()) cancel();
		started = true;
		schedule();
	}
	function status() {
		const { jobs, observations } = store.read();
		const failed = jobs.filter(j => j.attempts > RETRIES.length).length;
		return {
			pending: jobs.length - failed, failed,
			cards: new Set(observations.map(o => o.id)).size,
			notions: new Set(observations.map(o => comparable(o.notion))).size,
			errors: observations.filter(o => o.error).length,
		};
	}
	async function notions() {
		const { observations } = store.read();
		if (!observations.length) return [];
		const active = new Map((await deps.activeCards()).map(c => [c.id, c]));
		const cached = new Map<string, Set<string>>();
		return observations.reverse().flatMap(o => {
			const card = active.get(o.id);
			if (!card) return [];
			let sources = cached.get(o.chatId);
			if (!sources) {
				sources = new Set(deps.messages(o.chatId, 0)?.map(m => fingerprint(o.chatId, m)));
				cached.set(o.chatId, sources);
			}
			if (!sources.has(o.source)) return [];
			active.delete(o.id);
			return [{ ...card, chatId: o.chatId, messageId: o.messageId, recordedAt: o.recordedAt,
				error: o.errorSource && sources.has(o.errorSource) ? o.error : undefined }];
		});
	}
	return { start, cancel, enqueue, drain, status, notions };
}

// Next's startup hook and route handlers may be built into different bundles.
// They share a single scheduler and one profile per server process.
type Runtime = { directory: string; queue: ReturnType<typeof createMicroReviewQueue> };
function runtime() {
	const global = globalThis as typeof globalThis & { __lhMicroReview?: Runtime };
	const directory = path.join(/* turbopackIgnore: true */ PATHS.data, "study");
	if (global.__lhMicroReview?.directory !== directory) {
		const queue = createMicroReviewQueue({
			directory, messages: microMessages, analyze: analyzeMicroReview, admit: checkMicroReviewAdmission,
			publish: importAutomaticCard, activeCards: listAutomaticCards, enabled: isMicroReviewEnabled,
			afterCards: () => {
				void import("./coach-runtime.ts").then(module => module.requestCoachPreparation())
					.catch(() => console.warn("[study] Could not schedule exercise preparation."));
			},
		});
		onMicroReviewDisabled(queue.cancel);
		global.__lhMicroReview = { directory, queue };
	}
	return global.__lhMicroReview.queue;
}
export function startMicroReviews() {
	if (process.env.NEXT_PHASE !== "phase-production-build") runtime().start();
}
export function enqueueMicroReview(chatId: string, fromIndex: number) {
	if (process.env.NEXT_PHASE === "phase-production-build") return;
	const queue = runtime();
	queue.start();
	queue.enqueue(chatId, fromIndex);
}
export function microReviewStatus() { return runtime().status(); }
export function microReviewNotions() { return runtime().notions(); }
