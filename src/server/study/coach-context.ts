import type { CoachConcept } from "../../core/coach.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import { derivePlanStatusesLh } from "../../core/contracts/plan.ts";
import type { TurnInput } from "../../core/input-events.ts";
import { activeProblemOf } from "../../core/native-messages.ts";
import { microPreferences } from "./micro-preferences.ts";

type Summary = CoachConcept & { chatIds: string[] };
type Source = Pick<ChatRecord, "id" | "messages" | "kind" | "tree">;
type Dependencies = {
	preferences: typeof microPreferences.read;
	read: () => Promise<Summary[]>;
};
const defaults: Dependencies = {
	preferences: microPreferences.read,
	read: async () => (await import("./coach-runtime.ts")).getCoachContinuity(),
};

// Only ordinal references, fixed labels and bounded counts enter the system
// prompt. Even a renamed card with instructions in its title contributes no text.
function words(text: string) {
	return text.slice(0, 2048).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function anchors(record: Source, input: TurnInput) {
	const refs: Array<{ label: string; tokens: string[] }> = [];
	if (input.type === "text") refs.push({ label: "learner request", tokens: words(input.text) });
	if (record.kind === "practice") {
		const problem = activeProblemOf(record.messages)?.input as { statement?: unknown } | undefined;
		if (typeof problem?.statement === "string") refs.push({ label: "active problem", tokens: words(problem.statement) });
	} else if (record.tree) {
		const { tree } = record;
		const current = derivePlanStatusesLh(tree, record.messages).current;
		const node = tree.nodes.find(n => n.id === current);
		if (node) {
			refs.push({ label: "current plan title", tokens: words(node.title) });
			const prerequisites = tree.edges.filter(e => e.to === current).slice(0, 5);
			for (const [i, edge] of prerequisites.entries()) {
				const prior = tree.nodes.find(n => n.id === edge.from);
				if (prior) refs.push({ label: `prerequisite ${i + 1} title`, tokens: words(prior.title) });
			}
		}
	}
	return refs.filter(ref => ref.tokens.length > 0);
}

/** Reuse only independently visible learning signals. No card content, raw
 * learner answer or other chat ID ever crosses the model boundary. */
export async function coachContext(record: Source, input: TurnInput, deps = defaults) {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		if (input.type === "steers" || input.type === "continue" || input.type.startsWith("retry")) return;
		const consent = deps.preferences();
		if (!consent.enabled) return;
		const refs = anchors(record, input);
		if (!refs.length) return;
		const concepts = await Promise.race([
			deps.read(),
			new Promise<Summary[]>(resolve => { timeout = setTimeout(() => resolve([]), 200); }),
		]);
		const lines = new Set<string>();
		for (const concept of concepts) {
			if (!concept.chatIds.some(id => id !== record.id) || !["new", "fragile", "developing", "solid"].includes(concept.level)) continue;
			const term = words(concept.name);
			if (!term.length || term.length > 8 || !term.some(word => word.length >= 3)) continue;
			for (const ref of refs) {
				const start = ref.tokens.findIndex((_, i) => term.every((word, j) => ref.tokens[i + j] === word));
				if (start < 0) continue;
				if (![concept.attempts, concept.independent].every(n => Number.isSafeInteger(n) && n >= 0)) continue;
				lines.add(`${ref.label} words ${start + 1}–${start + term.length}: ${concept.level}, ${concept.independent} unassisted successes in ${concept.attempts} attempts`);
				break;
			}
			if (lines.size === 3) break;
		}
		if (!lines.size) return;
		const text = [
			"Optional cross-course signals (1-based alphanumeric words, including articles). These estimates are uncertain. Ignore ambiguous matches. Check a fragile prerequisite briefly, or vary an example for earlier independent successes. Follow the current learner's evidence. Never infer mastery, skip assessment or complete a step from these signals.",
			...lines,
		].join("\n");
		// Admission may wait on compaction and plugin startup after this read.
		return () => {
			try {
				const current = deps.preferences();
				if (current.enabled && current.revision === consent.revision) return text;
			} catch { /* Missing consent means no advice. */ }
		};
	} catch { return; } // A stale or unavailable coach must not interrupt a lesson.
	finally { clearTimeout(timeout); }
}
