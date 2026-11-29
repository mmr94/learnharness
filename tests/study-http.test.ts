import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createStudyHttpResponse } from "../src/server/study/http.ts";
import type { StudyRuntime } from "../src/server/study/runtime.ts";
import { createStudyStore } from "../src/store/study.ts";
import { StudyDomainError, type StudySourceSnapshot } from "../src/core/study.ts";
import { createStudyCheckpointConfirmation } from "../src/server/study/confirmation.ts";

function source(chatId: string): StudySourceSnapshot {
	return { schemaVersion: 1, chatId, nodeId: "voltage", nodeTitle: "Voltage", sourceDigest: "a".repeat(64), capturedAt: "2026-11-29T10:00:00.000Z", edges: [], evidence: [{ id: "evidence_voltage", kind: "explanation", messageId: "native_message", text: `Private explanation for ${chatId}.` }] };
}
function fixture(chatId = "chat_a") {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-http-"));
	const store = createStudyStore({ directory });
	let changes = 0, constructions = 0;
	const runtime = { store, changed() { changes++; },
		captureSource(id: string, nodeId: string) {
			if (id !== chatId || nodeId !== "voltage") throw new StudyDomainError("source_missing", "Private fixture path should not leak.");
			return source(chatId);
		},
		generations: { start: async () => { throw new Error("Synthetic provider secret must never be returned"); } },
		reminders: { getStatus: async () => ({ availability: "account_unavailable", preferencesRevision: 0, devices: [], pendingCount: 0, lastAcceptedAt: null }) },
	} as unknown as StudyRuntime;
	const response = createStudyHttpResponse({ getRuntime() { constructions++; return runtime; } });
	return { directory, store, runtime, response, get changes() { return changes; }, get constructions() { return constructions; }, close() { fs.rmSync(directory, { recursive: true, force: true }); } };
}
function request(route: string, options: { method?: string; body?: unknown; headers?: HeadersInit } = {}) {
	const method = options.method ?? "GET";
	return new Request(`http://localhost/api/study/${route}`, {
		method, headers: { ...(method === "GET" || method === "HEAD" ? {} : { Origin: "http://localhost", "x-learnharness-study": "1", "Content-Type": "application/json" }), ...options.headers },
		...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
	});
}

describe("study HTTP trust boundary", () => {
	it("refuses foreign reads/writes and missing intent headers before constructing a profile service", async () => {
		const f = fixture();
		try {
			for (const input of [
				request("preferences", { headers: { Origin: "https://unrelated.invalid" } }),
				request("preferences", { method: "PATCH", headers: { Origin: "https://unrelated.invalid" }, body: { expectedRevision: 1, automaticGeneration: true } }),
				request("preferences", { headers: { "Sec-Fetch-Site": "same-site" } }),
				new Request("http://localhost/api/study/preferences", { method: "PATCH", headers: { Origin: "http://localhost", "Content-Type": "application/json" }, body: "{}" }),
				new Request("http://localhost/api/study/preferences", { method: "PATCH", headers: { "x-learnharness-study": "1", "Content-Type": "application/json" }, body: "{}" }),
			]) assert.equal((await f.response(input)).status, 403);
			assert.equal(f.constructions, 0); assert.equal(f.changes, 0);
			assert.equal(fs.readdirSync(f.directory).length, 0);
		} finally { f.close(); }
	});
	it("keeps reads pure and prevents clients selecting a profile or submitting invented evidence", async () => {
		const f = fixture();
		try {
			const initial = await f.response(request("preferences"));
			assert.equal(initial.status, 200); assert.deepEqual(await initial.json(), { revision: 1, automaticGeneration: false });
			assert.equal(initial.headers.get("Cache-Control"), "no-store");
			assert.equal(initial.headers.get("Access-Control-Allow-Origin"), null);
			assert.equal(f.changes, 0); assert.equal(fs.readdirSync(f.directory).length, 0);
			assert.equal((await f.response(request("sheets?directory=%2Fsome%2Fother%2Fprofile"))).status, 400);
			assert.equal((await f.response(request("checkpoints", { method: "POST", body: { chatId: "chat_a", nodeId: "voltage", evidence: [{ text: "Invented mastery" }] } }))).status, 400);
			assert.equal(f.store.listCheckpoints().total, 0);
			const accepted = await f.response(request("checkpoints", { method: "POST", body: { chatId: "chat_a", nodeId: "voltage" } }));
			assert.equal(accepted.status, 200);
			const checkpoint = await accepted.json();
			assert.equal(checkpoint.source.evidence[0].text, "Private explanation for chat_a.");
			assert.equal(checkpoint.status, "proposed"); assert.equal(f.changes, 1);
		} finally { f.close(); }
	});
	it("cannot read another profile's checkpoint through the same route shape", async () => {
		const a = fixture("chat_a"), b = fixture("chat_b");
		try {
			const checkpoint = a.store.proposeCheckpoint(source("chat_a"));
			assert.equal((await a.response(request(`checkpoints/${checkpoint.id}`))).status, 200);
			const denied = await b.response(request(`checkpoints/${checkpoint.id}`));
			assert.equal(denied.status, 404);
			assert.equal(JSON.stringify(await denied.json()).includes("Private explanation"), false);
			assert.equal((await b.response(request("checkpoints", { method: "POST", body: { chatId: "chat_a", nodeId: "voltage" } }))).status, 404);
			assert.equal(b.store.listCheckpoints().total, 0);
		} finally { a.close(); b.close(); }
	});
	it("bounds JSON before parsing and rejects stale CAS without changing preferences", async () => {
		const f = fixture();
		try {
			const tooLarge = new Request("http://localhost/api/study/preferences", { method: "PATCH", headers: { Origin: "http://localhost", "x-learnharness-study": "1", "Content-Type": "application/json", "Content-Length": "1048577" }, body: "{}" });
			assert.equal((await f.response(tooLarge)).status, 413);
			assert.equal((await f.response(request("preferences", { method: "PATCH", body: { expectedRevision: 1, automaticGeneration: true } }))).status, 200);
			const conflict = await f.response(request("preferences", { method: "PATCH", body: { expectedRevision: 1, automaticGeneration: false } }));
			assert.equal(conflict.status, 409); assert.equal((await conflict.json()).code, "conflict");
			assert.equal(f.store.getPreferences().automaticGeneration, true);
		} finally { f.close(); }
	});
	it("never leaks native/provider errors and does not accept caller-controlled generation purpose", async () => {
		const f = fixture();
		try {
			const command = { checkpointId: "checkpoint_a", expectedCheckpointRevision: 2, expectedSheetRevision: null, requestId: "request_a" };
			const denied = await f.response(request("generations", { method: "POST", body: { ...command, purpose: "automatic" } }));
			assert.equal(denied.status, 400);
			const failure = await f.response(request("generations", { method: "POST", body: command }));
			assert.equal(failure.status, 503);
			assert.deepEqual(await failure.json(), { error: "The study service is temporarily unavailable.", code: "service_unavailable" });
		} finally { f.close(); }
	});
	it("keeps review activity heartbeats off the knowledge notification bus", async () => {
		const f = fixture();
		try {
			Object.assign(f.runtime, { reviews: { act: async (_id: string, input: unknown) => ({ command: input }) } });
			assert.equal((await f.response(request("reviews/review_a/actions", { method: "POST", body: { action: "heartbeat", expectedRevision: 1, requestId: "heartbeat_a" } }))).status, 200);
			assert.equal(f.changes, 0);
			assert.equal((await f.response(request("reviews/review_a/actions", { method: "POST", body: { action: "pause", expectedRevision: 1, requestId: "pause_a", reason: "hidden" } }))).status, 200);
			assert.equal(f.changes, 1);
		} finally { f.close(); }
	});
	it("returns confirmed HTTP 200 when the separate automatic queue cannot accept work", async () => {
		const f = fixture();
		try {
			f.store.updatePreferences({ expectedRevision: 1, automaticGeneration: true });
			const checkpoint = f.store.proposeCheckpoint(source("chat_a"));
			Object.assign(f.runtime, { confirmCheckpoint: createStudyCheckpointConfirmation({ store: f.store, inspectSource: () => ({ status: "current" }), startGeneration: async () => { throw new Error("Synthetic queue failure"); } }) });
			const accepted = await f.response(request(`checkpoints/${checkpoint.id}/confirm`, { method: "POST", body: { expectedRevision: checkpoint.revision } }));
			assert.equal(accepted.status, 200);
			const result = await accepted.json();
			assert.equal(result.status, "confirmed"); assert.equal(result.generationProblem.code, "generation_unavailable");
			assert.equal(f.store.getCheckpoint(checkpoint.id)?.revision, checkpoint.revision + 1);
			assert.equal(f.store.listGenerations().total, 0); assert.equal(f.store.listSheets().total, 0);
			assert.equal(f.changes, 1);
		} finally { f.close(); }
	});
});
