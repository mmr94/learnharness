"use client";

import { studyRequest } from "@/lib/study-client";
import type { ShortReviewCommand, ShortReviewList, ShortReviewSession, StartShortReviewInput } from "@/src/core";

export interface ReviewSelection { sheetId?: string }
export interface ReviewReadiness { duePropositions: number; newAvailable: number; nextDue: string | null }
export interface ReviewRequestOptions { signal?: AbortSignal; keepalive?: boolean }

/** The review screen uses only the authenticated host API. It never reads a
 * plugin store, computes FSRS, or sends a provider request. */
export interface ShortReviewApi {
	readiness(selection: ReviewSelection, options?: ReviewRequestOptions): Promise<ReviewReadiness>;
	list(options?: ReviewRequestOptions & { offset?: number; limit?: number }): Promise<ShortReviewList>;
	get(id: string, options?: ReviewRequestOptions): Promise<ShortReviewSession>;
	start(input: StartShortReviewInput, options?: ReviewRequestOptions): Promise<ShortReviewSession>;
	act(id: string, command: ShortReviewCommand, options?: ReviewRequestOptions): Promise<ShortReviewSession>;
}

export const shortReviewApi: ShortReviewApi = {
	readiness(selection, options) {
		const query = selection.sheetId ? `?sheetId=${encodeURIComponent(selection.sheetId)}` : "";
		return studyRequest<ReviewReadiness>(`readiness${query}`, options);
	},
	list: options => studyRequest<ShortReviewList>(`reviews?offset=${options?.offset ?? 0}&limit=${options?.limit ?? 10}`, options),
	get: (id, options) => studyRequest<ShortReviewSession>(`reviews/${encodeURIComponent(id)}`, options),
	start: (input, options) => studyRequest<ShortReviewSession>("reviews", { ...options, method: "POST", body: input }),
	act: (id, command, options) => studyRequest<ShortReviewSession>(`reviews/${encodeURIComponent(id)}/actions`, { ...options, method: "POST", body: command }),
};
