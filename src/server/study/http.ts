/** Bounded same-origin transport. Account authorization remains at the gateway;
 * this layer cannot select another profile, upstream, directory or provider. */
import { z } from "zod";
import { StudyDomainError, type StudyListQuery } from "../../core/study.ts";
import { isReviewNumber, isShortReviewChoice, type ShortReviewCommand, type ShortReviewListInput, type StartShortReviewInput } from "../../core/study-review.ts";
import type { StudyChangeArea } from "../../core/events.ts";
import { apiRequestRefusal, subscriptionRequestOrigin } from "../desktop-access.ts";
import type { StudyRuntime } from "./runtime.ts";

const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const MAX_BODY = 1024 * 1024;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const SAFE_ID = /^[A-Za-z0-9_-]{1,180}$/;
const coachAnswer = z.strictObject({
	exerciseId: z.uuid(),
	answer: z.string().max(4000).refine(text => text.trim().length > 0),
	assisted: z.boolean(),
});
class HttpError extends Error {
	constructor(readonly status: number, readonly code: string, message: string, readonly field?: string) { super(message); }
}
const reject = (field?: string): never => { throw new HttpError(400, "invalid_input", "Check the study request fields.", field); };
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
function exact(value: Record<string, unknown>, keys: string[]) { if (Object.keys(value).some(key => !keys.includes(key))) reject(); }
function id(value: unknown, field: string): string { if (typeof value !== "string" || !SAFE_ID.test(value)) return reject(field); return value; }
function nodeId(value: unknown): string { if (typeof value !== "string" || !value.length || value.length > 240 || /[\u0000-\u001f\u007f]/.test(value)) return reject("nodeId"); return value; }
function integer(value: unknown, field: string, minimum = 1): number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) return reject(field); return value; }
function boolean(value: unknown, field: string): boolean { if (typeof value !== "boolean") return reject(field); return value; }
function locale(request: Request): "fr" | "en" { return request.headers.get("cookie")?.match(/(?:^|;\s*)lh-locale=([^;]*)/)?.[1] === "en" ? "en" : "fr"; }
function optionalBoolean(value: unknown, field: string): boolean | undefined { return value === undefined ? undefined : boolean(value, field); }
function queryInteger(value: string | null, field: string, minimum: number, maximum: number): number | undefined {
	if (value === null) return;
	if (!/^(0|[1-9]\d{0,7})$/.test(value)) return reject(field);
	const number = Number(value); if (number < minimum || number > maximum) return reject(field); return number;
}
function queryKeys(query: URLSearchParams, allowed: string[]) {
	for (const name of query.keys()) if (!allowed.includes(name) || query.getAll(name).length !== 1) reject(name);
}
function pagination(query: URLSearchParams) {
	return { offset: queryInteger(query.get("offset"), "offset", 0, 1_000_000), limit: queryInteger(query.get("limit"), "limit", 1, 100) };
}
function searchablePage(query: URLSearchParams) {
	const search = query.get("search");
	if (search !== null && search.length > 500) reject("search");
	return { ...pagination(query), ...(search === null ? {} : { search }) };
}
function listQuery(query: URLSearchParams): StudyListQuery {
	queryKeys(query, ["offset", "limit", "search", "chatId", "archived"]);
	const chatId = query.get("chatId"), archived = query.get("archived");
	if (archived !== null && archived !== "true" && archived !== "false") reject("archived");
	return { ...searchablePage(query), ...(chatId === null ? {} : { chatId: id(chatId, "chatId") }), ...(archived === null ? {} : { archived: archived === "true" }) };
}
function scope(value: unknown): StartShortReviewInput["scope"] {
	if (value === undefined) return;
	if (!object(value)) return reject("scope");
	exact(value, ["deckIds", "propositionIds", "cueIds"]);
	const result: NonNullable<StartShortReviewInput["scope"]> = {};
	for (const key of ["deckIds", "propositionIds", "cueIds"] as const) {
		const selected = value[key]; if (selected === undefined) continue;
		if (!Array.isArray(selected) || selected.length > 1_000 || selected.some(item => typeof item !== "string" || item.length > 240 || !item.length || /[\u0000-\u001f\u007f]/.test(item))) return reject(`scope.${key}`);
		if (new Set(selected).size !== selected.length) return reject(`scope.${key}`);
		result[key] = selected as string[];
	}
	return result;
}

async function body(request: Request): Promise<Record<string, unknown>> {
	if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") throw new HttpError(415, "invalid_content_type", "Expected a JSON study request.");
	const advertised = request.headers.get("content-length");
	if (advertised && (!/^\d+$/.test(advertised) || Number(advertised) > MAX_BODY)) throw new HttpError(413, "request_too_large", "The study request is too large.");
	const reader = request.body?.getReader();
	if (!reader) return reject();
	const chunks: Uint8Array[] = []; let size = 0;
	try {
		for (;;) {
			const part = await reader.read(); if (part.done) break;
			size += part.value.byteLength;
			if (size > MAX_BODY) { await reader.cancel(); throw new HttpError(413, "request_too_large", "The study request is too large."); }
			chunks.push(part.value);
		}
	} finally { reader.releaseLock(); }
	let parsed: unknown;
	try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return reject(); }
	if (!object(parsed)) return reject();
	return parsed;
}

const ERROR_MAP: Record<string, { status: number; message: string }> = {
	invalid_input: { status: 400, message: "Check the study request fields." },
	"invalid-input": { status: 400, message: "Check the study request fields." },
	invalid_preferences: { status: 400, message: "Check the reminder settings." },
	invalid_subscription: { status: 400, message: "This device could not be registered for reminders." },
	not_found: { status: 404, message: "This study item is no longer available." },
	"not-found": { status: 404, message: "This study item is no longer available." },
	source_missing: { status: 404, message: "This learning source is no longer available." },
	conflict: { status: 409, message: "This study item changed. Reload it before retrying." },
	revision_conflict: { status: 409, message: "These reminder settings changed. Reload them before retrying." },
	"revision-conflict": { status: 409, message: "This review changed in another window. Reload it before retrying." },
	"request-conflict": { status: 409, message: "This request was already used for a different action." },
	"active-session-exists": { status: 409, message: "Another short review is active. Resume or pause it first." },
	source_stale: { status: 409, message: "This learning source changed. Review the current checkpoint." },
	"session-paused": { status: 409, message: "Resume the review before continuing." },
	"session-completed": { status: 409, message: "This review is finished." },
	"current-card-unfinished": { status: 409, message: "Finish or pause the current card before continuing." },
	"reveal-required": { status: 409, message: "Reveal the answer before assessing your recall." },
	"pending-rating": { status: 409, message: "Check the previous assessment before continuing." },
	"card-refresh-required": { status: 409, message: "This card must be refreshed before continuing." },
	not_ready: { status: 409, message: "The cards for this sheet are not ready for review." },
	sheet_cards_unavailable: { status: 409, message: "The cards for this sheet are not ready for review." },
	limit_reached: { status: 409, message: "Study storage has reached its limit. Existing records were preserved." },
	device_limit: { status: 409, message: "Too many devices are registered. Remove an unused device first." },
	rate_limited: { status: 429, message: "Please wait before requesting another reminder." },
	storage_unavailable: { status: 503, message: "Study storage is temporarily unavailable. Existing records were preserved." },
	"storage-invalid": { status: 503, message: "Study storage is temporarily unavailable. Existing records were preserved." },
	authority_unavailable: { status: 503, message: "Reminders are unavailable for this account. Reconnect and retry." },
	source_unavailable: { status: 503, message: "Review availability could not be checked. Retry shortly." },
	transport_unavailable: { status: 503, message: "The reminder service is temporarily unavailable." },
};
function failure(error: unknown): Response {
	if (error instanceof HttpError) return Response.json({ error: error.message, code: error.code, ...(error.field ? { field: error.field } : {}) }, { status: error.status, headers: HEADERS });
	const fields = object(error) ? error : {};
	const code = typeof fields.code === "string" ? fields.code : "";
	const known = Object.hasOwn(ERROR_MAP, code) ? ERROR_MAP[code] : undefined;
	const field = typeof fields.field === "string" && /^[A-Za-z][A-Za-z0-9_.]{0,80}$/.test(fields.field) ? fields.field : undefined;
	const validation = error instanceof StudyDomainError && error.fields ? error.fields : undefined;
	return Response.json({ error: known?.message ?? "The study service is temporarily unavailable.", code: known ? code : "service_unavailable", ...(field ? { field } : {}), ...(validation ? { fields: validation } : {}) }, { status: known?.status ?? 503, headers: { ...HEADERS, ...(known?.status === 429 ? { "Retry-After": "60" } : {}) } });
}

export interface StudyHttpDependencies {
	getRuntime(): Promise<StudyRuntime> | StudyRuntime;
	/** Native access seam: only tests may replace it. */
	refusal?(request: Request): string | undefined;
}
export function createStudyHttpResponse(deps: StudyHttpDependencies) {
	return async (request: Request): Promise<Response> => {
		try {
			if (!METHODS.has(request.method)) throw new HttpError(405, "method_not_allowed", "Unsupported study method.");
			const refusal = (deps.refusal ?? apiRequestRefusal)(request);
			if (refusal) throw new HttpError(403, "access_denied", "Open this study page from LearnHarness.");
			const addressed = subscriptionRequestOrigin(request), supplied = request.headers.get("origin"), site = request.headers.get("sec-fetch-site");
			const reads = request.method === "GET" || request.method === "HEAD";
			if (!addressed || supplied && supplied !== addressed || site === "cross-site" || site === "same-site"
				|| !reads && (supplied !== addressed || request.headers.get("x-learnharness-study") !== "1")) {
				throw new HttpError(403, "same_origin_required", "Study actions require a same-origin LearnHarness request.");
			}
			const url = new URL(request.url);
			if (!url.pathname.startsWith("/api/study/")) throw new HttpError(404, "not_found", "This study route is unavailable.");
			let parts: string[];
			try { parts = url.pathname.slice("/api/study/".length).split("/").map(value => decodeURIComponent(value)); } catch { return reject(); }
			if (parts.some(part => !part || part === "." || part === ".." || /[\\\u0000-\u001f\u007f]/.test(part))) return reject();
			const runtime = await deps.getRuntime();
			const [family, item, operation] = parts;
			let result: unknown;
			let notify = true;
			if (family === "preferences" && parts.length === 1) {
				if (reads) { queryKeys(url.searchParams, []); result = runtime.store.getPreferences(); }
				else if (request.method === "PATCH") {
					const value = await body(request); exact(value, ["expectedRevision", "automaticGeneration"]);
					result = runtime.store.updatePreferences({ expectedRevision: integer(value.expectedRevision, "expectedRevision"), automaticGeneration: boolean(value.automaticGeneration, "automaticGeneration") });
				} else throw new HttpError(405, "method_not_allowed", "Unsupported study method.");
			} else if (family === "micro-preferences" && parts.length === 1) {
				queryKeys(url.searchParams, []);
				if (reads) result = runtime.microPreferences.read();
				else if (request.method === "PUT") {
					const value = await body(request); exact(value, ["expectedRevision", "enabled"]);
					result = runtime.microPreferences.update(integer(value.expectedRevision, "expectedRevision"), boolean(value.enabled, "enabled"));
				} else throw new HttpError(405, "method_not_allowed", "Unsupported study method.");
			} else if (family === "coach") {
				queryKeys(url.searchParams, []);
				if (parts.length === 1 && reads) {
					const plan = await runtime.getCoachPlan();
					// Even a full exercise is structurally assignable to CoachTask.
					// Only return the public fields until the learner has answered.
					result = { ...plan, tasks: plan.tasks.map(({ id, cardId, notion, kind, prompt, choices, hint, createdAt, diagram }) =>
						({ id, cardId, notion, kind, prompt, choices, hint, createdAt, diagram })) };
				} else if (parts.length === 2 && item === "answer" && request.method === "POST") {
					const parsed = coachAnswer.safeParse(await body(request));
					if (!parsed.success) return reject(parsed.error.issues[0]?.path[0]?.toString());
					result = await runtime.submitCoachAnswer(parsed.data);
				} else if (parts.length === 1 || (parts.length === 2 && item === "answer")) {
					throw new HttpError(405, "method_not_allowed", "Unsupported study method.");
				} else throw new HttpError(404, "not_found", "This study route is unavailable.");
			} else if (family === "notions" && reads && parts.length === 1) {
				queryKeys(url.searchParams, ["offset", "limit", "search"]);
				result = await runtime.listConcepts(searchablePage(url.searchParams));
			} else if (family === "sources" && reads) {
				if (parts.length === 1) { queryKeys(url.searchParams, ["chatId"]); result = runtime.listSources(id(url.searchParams.get("chatId"), "chatId")); }
				else if (parts.length === 3) { queryKeys(url.searchParams, []); result = runtime.captureSource(id(item, "chatId"), nodeId(operation)); }
				else throw new HttpError(404, "not_found", "This study route is unavailable.");
			} else if (family === "sheets") {
				if (parts.length === 1 && reads) result = runtime.store.listSheets(listQuery(url.searchParams));
				else if (parts.length === 2 && reads) { queryKeys(url.searchParams, []); result = runtime.getSheetDetail(id(item, "sheetId")); }
				else if (parts.length === 2 && request.method === "PATCH") {
					const value = await body(request); exact(value, ["expectedRevision", "content"]);
					const sheet = runtime.store.editSheet({ id: id(item, "sheetId"), expectedRevision: integer(value.expectedRevision, "expectedRevision"), content: runtime.validateSheetContent(value.content) });
					result = runtime.getSheetDetail(sheet.id);
				} else if (parts.length === 3 && operation === "history" && reads) {
					queryKeys(url.searchParams, ["offset", "limit"]); result = runtime.store.getSheetHistory(id(item, "sheetId"), pagination(url.searchParams));
				} else if (parts.length === 3 && operation === "archive" && request.method === "POST") {
					const value = await body(request); exact(value, ["expectedRevision", "archived"]);
					const sheet = runtime.store.archiveSheet({ id: id(item, "sheetId"), expectedRevision: integer(value.expectedRevision, "expectedRevision"), archived: boolean(value.archived, "archived") });
					result = runtime.getSheetDetail(sheet.id);
				} else if (parts.length === 3 && operation === "cards" && reads) {
					queryKeys(url.searchParams, []); result = await runtime.cards.get(id(item, "sheetId"));
				} else if (parts.length === 4 && operation === "cards" && parts[3] === "import" && request.method === "POST") {
					const value = await body(request); exact(value, ["version", "expectedRevision", "requestId"]);
					result = await runtime.cards.import({ sheetId: id(item, "sheetId"), sheetVersion: integer(value.version, "version"), expectedSheetRevision: integer(value.expectedRevision, "expectedRevision"), requestId: id(value.requestId, "requestId") });
				} else throw new HttpError(404, "not_found", "This study route is unavailable.");
			} else if (family === "checkpoints") {
				if (parts.length === 1 && reads) result = runtime.store.listCheckpoints(listQuery(url.searchParams));
				else if (parts.length === 1 && request.method === "POST") {
					const value = await body(request); exact(value, ["chatId", "nodeId"]);
					result = runtime.store.proposeCheckpoint(runtime.captureSource(id(value.chatId, "chatId"), nodeId(value.nodeId)));
				} else if (parts.length === 2 && reads) {
					queryKeys(url.searchParams, []); result = runtime.store.getCheckpoint(id(item, "checkpointId"));
					if (!result) throw new HttpError(404, "not_found", "This checkpoint is no longer available.");
				} else if (parts.length === 3 && operation === "confirm" && request.method === "POST") {
					const value = await body(request); exact(value, ["expectedRevision"]);
					result = await runtime.confirmCheckpoint(id(item, "checkpointId"), integer(value.expectedRevision, "expectedRevision"), locale(request));
				} else throw new HttpError(404, "not_found", "This study route is unavailable.");
			} else if (family === "generation-availability" && parts.length === 1 && reads) {
				queryKeys(url.searchParams, ["purpose"]); const purpose = url.searchParams.get("purpose") ?? "manual";
				if (purpose !== "manual" && purpose !== "automatic") return reject("purpose"); result = await runtime.generations.availability(purpose);
			} else if (family === "generations") {
				if (parts.length === 1 && reads) { queryKeys(url.searchParams, ["offset", "limit"]); result = runtime.store.listGenerations(pagination(url.searchParams)); }
				else if (parts.length === 1 && request.method === "POST") {
					const value = await body(request); exact(value, ["checkpointId", "expectedCheckpointRevision", "expectedSheetRevision", "requestId", "replaceEdited", "regenerate"]);
					result = await runtime.generations.start({ checkpointId: id(value.checkpointId, "checkpointId"), expectedCheckpointRevision: integer(value.expectedCheckpointRevision, "expectedCheckpointRevision"), expectedSheetRevision: value.expectedSheetRevision === null ? null : integer(value.expectedSheetRevision, "expectedSheetRevision"), requestId: id(value.requestId, "requestId"), replaceEdited: optionalBoolean(value.replaceEdited, "replaceEdited"), regenerate: optionalBoolean(value.regenerate, "regenerate"), purpose: "manual", locale: locale(request) });
				} else if (parts.length === 2 && reads) {
					queryKeys(url.searchParams, []); result = await runtime.generations.get(id(item, "generationId"));
					if (!result) throw new HttpError(404, "not_found", "This generation is no longer available.");
				} else if (parts.length === 3 && operation === "cancel" && request.method === "POST") {
					const value = await body(request); exact(value, []); result = await runtime.generations.cancel(id(item, "generationId"));
				} else throw new HttpError(404, "not_found", "This study route is unavailable.");
			} else if (family === "readiness" && parts.length === 1 && reads) {
				queryKeys(url.searchParams, ["sheetId"]); const sheetId = url.searchParams.get("sheetId");
				result = await runtime.readiness(sheetId === null ? undefined : id(sheetId, "sheetId"));
			} else if (family === "reviews") {
				if (parts.length === 1 && reads) {
					queryKeys(url.searchParams, ["offset", "limit", "status"]); const status = url.searchParams.get("status");
					if (status !== null && !["active", "paused", "completed"].includes(status)) return reject("status");
					result = await runtime.reviews.list({ ...pagination(url.searchParams), ...(status === null ? {} : { status: status as ShortReviewListInput["status"] }) });
				} else if (parts.length === 1 && request.method === "POST") {
					const value = await body(request); exact(value, ["budgetMinutes", "scope", "sheetId", "requestId"]);
					if (value.budgetMinutes !== 3 && value.budgetMinutes !== 5 && value.budgetMinutes !== 10) return reject("budgetMinutes");
					if (value.sheetId !== undefined && value.scope !== undefined) return reject("scope");
					result = await runtime.startReview({ budgetMinutes: value.budgetMinutes, requestId: id(value.requestId, "requestId"), ...(value.sheetId === undefined ? { scope: scope(value.scope) } : { sheetId: id(value.sheetId, "sheetId") }) });
				} else if (parts.length === 2 && reads) { queryKeys(url.searchParams, []); result = await runtime.reviews.get(id(item, "reviewId")); }
				else if (parts.length === 3 && operation === "actions" && request.method === "POST") {
					const value = await body(request); exact(value, ["action", "expectedRevision", "requestId", "rating", "reason", "choice", "value"]);
					if (typeof value.action !== "string" || !["heartbeat", "pause", "resume", "next", "reveal", "rate", "reconcile", "finish"].includes(value.action)) return reject("action");
					if (value.choice !== undefined && (value.action !== "reveal" || !isShortReviewChoice(value.choice))) return reject("choice");
					if (value.value !== undefined && (value.action !== "reveal" || value.choice !== undefined || !isReviewNumber(value.value))) return reject("value");
					if (value.action === "rate" ? ![1, 2, 3, 4].includes(value.rating as number) : value.rating !== undefined) return reject("rating");
					if (value.action !== "pause" && value.reason !== undefined || value.reason !== undefined && value.reason !== "user" && value.reason !== "hidden") return reject("reason");
					notify = value.action !== "heartbeat";
					result = await runtime.reviews.act(id(item, "reviewId"), { ...value, expectedRevision: integer(value.expectedRevision, "expectedRevision"), requestId: id(value.requestId, "requestId") } as ShortReviewCommand);
				} else throw new HttpError(404, "not_found", "This study route is unavailable.");
			} else if (family === "reminders") {
				if (parts.length === 1 && reads) { queryKeys(url.searchParams, []); result = await runtime.reminders.getStatus(); }
				else if (parts.length === 2 && item === "key" && reads) { queryKeys(url.searchParams, []); result = { publicKey: await runtime.reminders.getPublicKey() }; }
				else if (parts.length === 2 && item === "preferences" && request.method === "PUT") {
					const value = await body(request); exact(value, ["preferences", "expectedRevision"]); result = await runtime.reminders.updatePreferences(value.preferences, integer(value.expectedRevision, "expectedRevision", 0));
				} else if (parts.length === 2 && item === "snooze" && request.method === "POST") {
					const value = await body(request); exact(value, ["until", "expectedRevision"]); if (value.until !== null && typeof value.until !== "string") return reject("until");
					result = await runtime.reminders.snooze(value.until, integer(value.expectedRevision, "expectedRevision", 0));
				} else if (parts.length === 2 && item === "devices" && request.method === "POST") {
					const value = await body(request); exact(value, ["subscription", "label"]); if (value.label !== undefined && (typeof value.label !== "string" || value.label.length > 100)) return reject("label");
					result = await runtime.reminders.registerDevice({ subscription: value.subscription, ...(value.label === undefined ? {} : { label: value.label as string }) });
				} else if (parts.length === 3 && item === "devices" && request.method === "DELETE") {
					const value = await body(request); exact(value, []); await runtime.reminders.removeDevice(id(operation, "deviceId")); result = { ok: true };
				} else if (parts.length === 4 && item === "devices" && parts[3] === "test" && request.method === "POST") {
					const value = await body(request); exact(value, []); result = await runtime.reminders.testDevice(id(operation, "deviceId"));
				} else throw new HttpError(404, "not_found", "This study route is unavailable.");
			} else throw new HttpError(404, "not_found", "This study route is unavailable.");
			// Activity heartbeats persist a private lease; they are not a list or
			// knowledge change and must not make every window refetch its library.
			if (!reads && notify) runtime.changed(undefined, family === "micro-preferences" ? "preferences" : family === "coach" ? "reviews" : family as StudyChangeArea);
			return request.method === "HEAD" ? new Response(null, { headers: HEADERS }) : Response.json(result, { headers: HEADERS });
		} catch (error) { return failure(error); }
	};
}
