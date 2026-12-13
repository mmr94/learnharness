import type { CoachFeedback, CoachPlan } from "../src/core/index.ts";
import { studyRequest } from "./study-client.ts";

export function getCoachPlan(signal?: AbortSignal): Promise<CoachPlan> {
	return studyRequest<CoachPlan>("/coach", { signal });
}

export function submitCoachAnswer(
	input: { exerciseId: string; answer: string; assisted: boolean },
	signal?: AbortSignal,
): Promise<CoachFeedback> {
	return studyRequest<CoachFeedback>("/coach/answer", { method: "POST", body: input, signal });
}
