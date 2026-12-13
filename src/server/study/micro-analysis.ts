import path from "node:path";
import { PATHS } from "../../../config.ts";
import { microReviewContext, readMicroReviewResult, type MicroReviewCard, type MicroReviewMessage } from "../../agent/micro-review.ts";
import { connectionBackgroundAllowed } from "../../agent/subscription-connections.ts";
import type { PluginInference, PluginInferenceRequest } from "../../core/plugins.ts";
import { createPluginInference, type PluginInferenceDeps } from "../plugin-inference.ts";

export interface MicroAnalysisDependencies {
	directory: string;
	inferenceDeps?: PluginInferenceDeps;
	backgroundAllowed?(provider: string): boolean;
}

/** Share one explicit model pin across the separate calls of a single job.
 * The caller owns opt-in, source freshness, cancellation and durable retries. */
export function createStudyModelSession(deps: MicroAnalysisDependencies, check?: () => void) {
	let pinned: PluginInferenceRequest["model"] | undefined;
	const adapter = (signal: AbortSignal) => createPluginInference({ signal, dataDirectory: deps.directory }, deps.inferenceDeps).inference;
	async function admission(inference: PluginInference) {
		const catalog = await inference.catalog(), pin = catalog.slots.cheap;
		if (!pin?.model) throw new Error("model_required");
		const selected = catalog.models.find(model => model.provider === pin.model.provider && model.id === pin.model.id);
		if (!selected || (pin.thinkingLevel && !selected.supportedLevels.includes(pin.thinkingLevel))) throw new Error("model_unavailable");
		if (!catalog.providers.some(entry => entry.id === pin.model.provider && entry.keyPresent)) throw new Error("provider_required");
		if (!(deps.backgroundAllowed ?? connectionBackgroundAllowed)(pin.model.provider)) throw new Error("background_consent_required");
		const model = { ...pin.model, thinkingLevel: pin.thinkingLevel };
		if (pinned && (pinned.provider !== model.provider || pinned.id !== model.id || pinned.thinkingLevel !== model.thinkingLevel))
			throw new Error("model_changed");
		pinned = model;
		const maxTokens = selected.maxTokens;
		return {
			model,
			maxTokens: maxTokens && maxTokens > 0 && Number.isSafeInteger(maxTokens) ? Math.min(4096, maxTokens) : 4096,
		};
	}

	async function checkMicroReviewAdmission(signal: AbortSignal): Promise<void> {
		await admission(adapter(signal));
		signal.throwIfAborted();
	}

	async function submit(context: PluginInferenceRequest["context"], signal: AbortSignal, timeoutMs = 120_000) {
		signal.throwIfAborted();
		const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
		const inference = adapter(bounded);
		const { model, maxTokens } = await admission(inference);
		check?.();
		const result = await inference.complete({
			model, context, purpose: "background", signal: bounded, options: { maxTokens, timeoutMs, maxRetries: 0 },
		});
		bounded.throwIfAborted();
		if (result.stopReason !== "toolUse") throw new Error("micro_review_incomplete");
		const calls = result.content.filter(part => part.type === "toolCall");
		if (calls.length !== 1 || calls[0]?.name !== "submit_result" || calls[0].argumentsError) throw new Error("micro_review_invalid_submission");
		await admission(inference);
		bounded.throwIfAborted();
		return calls[0].arguments;
	}
	return { submit, checkMicroReviewAdmission };
}

export function createMicroReviewAnalysis(deps: MicroAnalysisDependencies) {
	async function checkMicroReviewAdmission(signal: AbortSignal): Promise<void> {
		await createStudyModelSession(deps).checkMicroReviewAdmission(signal);
	}
	async function analyzeMicroReview(messages: MicroReviewMessage[], signal: AbortSignal, check?: () => void): Promise<MicroReviewCard[]> {
		signal.throwIfAborted();
		const snapshot = messages.map(({ id, role, text }) => ({ id, role, text }));
		const context = microReviewContext(snapshot);
		if (!snapshot.some(message => message.role === "assistant")) return [];
		return readMicroReviewResult(await createStudyModelSession(deps, check).submit(context, signal), snapshot);
	}
	return { analyzeMicroReview, checkMicroReviewAdmission };
}

export const { analyzeMicroReview, checkMicroReviewAdmission } = createMicroReviewAnalysis({
	directory: path.join(/* turbopackIgnore: true */ PATHS.data, "study", "generation"),
});
