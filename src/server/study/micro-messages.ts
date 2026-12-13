/** A small, learner-visible projection. Never serialize a native transcript,
 * tool arguments, arbitrary plugin output, hidden solutions or model reasoning. */
import {
	activeProblemOf, failedOutputCallIds, pluginQuestionCallsOf, pluginQuestionResultMatches,
	problemInputForConclude, questionCallsOf, userFacingTextOf, type LhMessage,
} from "../../core/native-messages.ts";
import { readPluginProblemSubmission } from "../../core/plugin-problems.ts";
import { readPluginQuestionAnswer } from "../../core/plugin-questions.ts";
import { toolQuestionKind } from "../../core/pending.ts";
import { parseQuestionInput } from "../../core/tool-parts.ts";
import { stores } from "../stores.ts";

type Excerpt = { id: string; role: "user" | "assistant"; text: string };
type Result = Extract<LhMessage, { role: "toolResult" }>;
function fields(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function lines(...values: unknown[]): string {
	return values.filter((v): v is string => typeof v === "string" && !!v.trim()).join("\n").trim();
}

// Drop suspicious messages as a unit. Redacting only a token fragment can
// leave a usable credential, and truncated examples make poor evidence.
const sensitive = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_)[a-zA-Z0-9_-]{16,}|(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|cookie|mot de passe)["']?\s*[:=]\s*\S|[?&](?:code|token|key)=\S+|data:[^\s,]*;base64,/i;

export function isSensitiveReviewText(text: string): boolean {
	return sensitive.test(text);
}

function answerText(result: Result, owner: LhMessage): string {
	if (result.isError || owner.role !== "assistant") return "";
	const native = questionCallsOf([owner]).find(c => c.status === "answerable" &&
		c.toolCallId === result.toolCallId && c.tool === result.toolName);
	if (native) {
		const kind = toolQuestionKind(native.tool);
		const question = parseQuestionInput(native.tool, native.input);
		const data = fields(result.details);
		if (kind === "ask" || !question || data.kind !== kind || data.questionText !== question.question ||
			data.dismissed || typeof data.answeredAt !== "string" || !Number.isFinite(Date.parse(data.answeredAt))) return "";
		const labels = Array.isArray(data.answers) ? data.answers.map(a => fields(a).label) : [];
		const answer = lines(data.text, ...labels, data.thinking, data.readingThinking);
		if (!answer && data.dontKnow !== true) return "";
		// Grade and explanation are separate from what the learner actually
		// wrote. Never attribute a fragment of either to the learner.
		return JSON.stringify({ question: question.question, learnerAnswer: answer,
			result: data.dontKnow === true ? "unknown" : kind === "quiz" && typeof data.correct === "boolean"
				? (data.correct ? "correct" : "incorrect") : "ungraded",
			feedback: kind === "quiz" && typeof data.explanation === "string" ? data.explanation : undefined });
	}
	for (const call of pluginQuestionCallsOf([owner])) {
		if (!call.snapshot || !pluginQuestionResultMatches(result, call.occurrence, call.annotation)) continue;
		const answer = readPluginQuestionAnswer(result.details, call.snapshot);
		if (!answer) continue;
		const text = lines(answer.answer, answer.thinking, answer.readingThinking);
		if (text) return JSON.stringify({ question: call.snapshot.input.question, learnerAnswer: text });
	}
	return "";
}

/** The cursor counts physical stored messages, including skipped entries.
 * Earlier questions may contextualize an answer but are never enqueued alone. */
export function microMessages(chatId: string, fromIndex = 0): Excerpt[] | null {
	if (!/^[a-zA-Z0-9_-]{1,180}$/.test(chatId) || !Number.isSafeInteger(fromIndex) || fromIndex < 0) return null;
	const record = stores.chatStore.getChat(chatId);
	if (!record || record.id !== chatId || !Array.isArray(record.messages)) return null;
	const { messages } = record;
	const excerpts: Excerpt[] = [];
	const seen = new Set<string>();
	const failed = failedOutputCallIds(messages);
	const push = (id: string, role: Excerpt["role"], text: string) => {
		if (!text || isSensitiveReviewText(text)) return;
		const excerpt = { id, role, text };
		if (Buffer.byteLength(JSON.stringify(excerpt)) <= 100 * 1024) excerpts.push(excerpt);
	};
	let owner: LhMessage | undefined;
	for (const [index, m] of messages.entries()) {
		if (typeof m.id !== "string" || !m.id || m.id.length > 200 || /[\x00-\x1f\x7f]/.test(m.id) || m.id.startsWith("c_")) continue;
		if (seen.has(m.id)) return null;
		seen.add(m.id);
		if (m.role === "assistant") {
			owner = ["aborted", "error", "length", "pending"].includes(m.stopReason) ? undefined : m;
			if (!owner || index < fromIndex) continue;
			const text = userFacingTextOf(m.content, failed);
			for (const block of m.content) {
				if (block.type !== "toolCall" || block.name !== "conclude" || block.argumentsError || block.arguments.outcome === "dismissed") continue;
				const ack = messages.slice(index + 1).find(next => next.role === "assistant" ||
					next.role === "toolResult" && next.toolCallId === block.id);
				if (ack?.role !== "toolResult" || ack.isError || ack.toolName !== "conclude") continue;
				const problem = problemInputForConclude(messages, block.id);
				if (problem) text.push(lines(problem.statement, block.arguments.outcome, block.arguments.verdict, problem.modelSolution));
			}
			push(m.id, "assistant", lines(...text));
		} else if (index >= fromIndex) {
			if (m.role === "user") push(m.id, "user", lines(...userFacingTextOf(m.content)));
			if (m.role === "toolResult" && owner) push(m.id, "user", answerText(m, owner));
			if (m.role === "custom" && (m.customType === "practice-thinking" || m.customType === "plugin-problem-submission")) {
				const active = activeProblemOf(messages.slice(0, index));
				if (!active) continue;
				const data = fields(m.details);
				const submission = readPluginProblemSubmission(m.details);
				const answer = m.customType === "practice-thinking"
					? (data.problemCallId === active.toolCallId ? lines(data.text) : "")
					: (submission && submission.problemId === active.pluginProblem?.problemId ? lines(submission.submission, submission.thinking) : "");
				const question = fields(active.input).statement;
				if (answer && typeof question === "string") push(m.id, "user", JSON.stringify({ question, learnerAnswer: answer }));
			}
		}
	}
	return excerpts;
}
