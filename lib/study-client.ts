/** Same-origin transport for the study surfaces. This helper never retries a
 * mutation: callers retain their requestId and reconcile uncertain results. */
export interface StudyRequestOptions {
	method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	body?: unknown;
	signal?: AbortSignal;
	keepalive?: boolean;
}

export class StudyRequestError extends Error {
	constructor(
		public readonly code: string,
		message: string,
		public readonly status = 0,
		public readonly field?: string,
		public readonly uncertain = false,
		public readonly fields?: Record<string, string>,
	) { super(message); this.name = "StudyRequestError"; }
}

function endpoint(value: string): string {
	const base = "https://learnharness.invalid";
	const route = value.startsWith("/api/study/") ? value : `/api/study/${value.replace(/^\//, "")}`;
	const url = new URL(route, base);
	if (url.origin !== base || !url.pathname.startsWith("/api/study/") || url.hash || /[\\\u0000-\u001f\u007f]/.test(value)) {
		throw new StudyRequestError("invalid_request", "Invalid study request.");
	}
	return `${url.pathname}${url.search}`;
}

function signalSessionChanged() {
	if (typeof window === "undefined" || typeof window.BroadcastChannel !== "function") return;
	try {
		const channel = new window.BroadcastChannel("lh-account-session");
		channel.postMessage({ type: "session-changed" });
		channel.close();
	} catch { /* A restricted browser store cannot prevent the visible error. */ }
}

export async function studyRequest<T>(path: string, options: StudyRequestOptions = {}): Promise<T> {
	const target = endpoint(path);
	const method = options.method ?? "GET";
	const mutates = method !== "GET";
	const controller = new AbortController();
	const abort = () => controller.abort(options.signal?.reason);
	if (options.signal?.aborted) abort();
	else options.signal?.addEventListener("abort", abort, { once: true });
	const timeout = setTimeout(() => controller.abort(new Error("Study request timeout")), 20_000);
	try {
		const response = await fetch(target, {
			method, credentials: "same-origin", cache: "no-store", redirect: "error",
			signal: controller.signal, keepalive: options.keepalive,
			headers: { Accept: "application/json", ...(mutates ? { "Content-Type": "application/json", "x-learnharness-study": "1" } : {}) },
			...(mutates ? { body: JSON.stringify(options.body ?? {}) } : {}),
		});
		let result: unknown;
		try { result = await response.json(); }
		catch { throw new StudyRequestError("invalid_response", "The study service returned an invalid response.", response.status, undefined, mutates); }
		if (!response.ok) {
			if (response.status === 401) signalSessionChanged();
			const fields = result && typeof result === "object" ? result as Record<string, unknown> : {};
			throw new StudyRequestError(
				typeof fields.code === "string" ? fields.code : response.status === 401 ? "auth_required" : "request_failed",
				typeof fields.error === "string" ? fields.error : response.status === 401 ? "Sign in again." : "The study request could not be completed.",
				response.status, typeof fields.field === "string" ? fields.field : undefined, mutates && (response.status >= 500 || response.status === 408),
				fields.fields && typeof fields.fields === "object" && !Array.isArray(fields.fields)
					? Object.fromEntries(Object.entries(fields.fields).filter(([key, value]) => /^[A-Za-z][A-Za-z0-9_.]{0,80}$/.test(key) && typeof value === "string" && value.length <= 200)) as Record<string, string>
					: undefined,
			);
		}
		return result as T;
	} catch (error) {
		if (error instanceof StudyRequestError) throw error;
		throw new StudyRequestError(
			options.signal?.aborted ? "request_cancelled" : controller.signal.aborted ? "request_timeout" : "network_error",
			options.signal?.aborted ? "The study request was cancelled." : "The study service could not be reached. Retry when connected.",
			0, undefined, mutates,
		);
	} finally {
		clearTimeout(timeout);
		options.signal?.removeEventListener("abort", abort);
	}
}
