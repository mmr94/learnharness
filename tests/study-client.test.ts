import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { studyRequest, StudyRequestError } from "../lib/study-client.ts";

describe("study same-origin client", () => {
	it("keeps requests on the study API and refuses normalized path escapes", async () => {
		const original = globalThis.fetch;
		const calls: Array<{ input: unknown; options?: RequestInit }> = [];
		globalThis.fetch = (async (input, options) => {
			calls.push({ input, options }); return Response.json({ total: 0 });
		}) as typeof fetch;
		try {
			assert.deepEqual(await studyRequest("/sheets?limit=10"), { total: 0 });
			assert.equal(calls[0]?.input, "/api/study/sheets?limit=10");
			assert.equal(calls[0]?.options?.credentials, "same-origin");
			assert.equal(calls[0]?.options?.cache, "no-store");
			await assert.rejects(studyRequest("../keys"), error => error instanceof StudyRequestError && error.code === "invalid_request");
			assert.equal(calls.length, 1);
		} finally { globalThis.fetch = original; }
	});
	it("preserves a durable mutation command, forwards keepalive and never retries it", async () => {
		const original = globalThis.fetch;
		let calls = 0;
		globalThis.fetch = (async (_input, options) => {
			calls++;
			assert.equal(options?.keepalive, true);
			assert.equal(new Headers(options?.headers).get("x-learnharness-study"), "1");
			assert.deepEqual(JSON.parse(String(options?.body)), { action: "rate", requestId: "durable-one" });
			throw new TypeError("Synthetic disconnect after send");
		}) as typeof fetch;
		try {
			await assert.rejects(studyRequest("reviews/r/actions", { method: "POST", body: { action: "rate", requestId: "durable-one" }, keepalive: true }), error =>
				error instanceof StudyRequestError && error.code === "network_error" && error.uncertain);
			assert.equal(calls, 1);
		} finally { globalThis.fetch = original; }
	});
	it("retains safe validation fields and reports a conflict without retry", async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async () => Response.json({ code: "invalid_input", error: "Check the fields.", fields: { title: "Invalid value", "method.0": "Invalid value" } }, { status: 400 })) as typeof fetch;
		try {
			await assert.rejects(studyRequest("sheets/s", { method: "PATCH", body: {} }), error => {
				assert(error instanceof StudyRequestError);
				assert.equal(error.status, 400); assert.equal(error.uncertain, false);
				assert.deepEqual(error.fields, { title: "Invalid value", "method.0": "Invalid value" }); return true;
			});
		} finally { globalThis.fetch = original; }
	});
	it("does not treat non-JSON successful responses as acknowledged mutations", async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
		try {
			await assert.rejects(studyRequest("checkpoints", { method: "POST", body: {} }), error => error instanceof StudyRequestError && error.code === "invalid_response" && error.uncertain);
		} finally { globalThis.fetch = original; }
	});
	it("retains uncertain acknowledgement on server failures after a mutation", async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async () => Response.json({ code: "storage_unavailable", error: "Retry after reconnecting." }, { status: 503 })) as typeof fetch;
		try {
			await assert.rejects(studyRequest("reviews/r/actions", { method: "POST", body: { action: "rate", requestId: "same-receipt" } }), error => error instanceof StudyRequestError && error.status === 503 && error.uncertain);
		} finally { globalThis.fetch = original; }
	});
});
