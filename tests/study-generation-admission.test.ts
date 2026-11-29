import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Type } from "typebox";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { createPluginWorkerService, type PluginWorkerServiceDeps } from "../src/agent/plugin-workers.ts";
import { createPluginTaskRecordStore } from "../src/store/plugin-task-records.ts";

const model = { provider: "study-fixture", id: "offline" };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}
function fixture(t: TestContext, beforeRequest: PluginWorkerServiceDeps["beforeRequest"], produce: (index: number) => unknown = () => "Valid result") {
	const directory = mkdtempSync(join(tmpdir(), "lh-study-admission-"));
	let requests = 0;
	const store = createPluginTaskRecordStore(directory);
	const service = createPluginWorkerService({
		store, beforeRequest,
		engineFor: () => ({ model: { provider: model.provider, id: model.id, api: "fixture" } as never,
			streamFn: () => {
				const stream = new AssistantMessageEventStream();
				const result = produce(requests++);
				const message: AssistantMessage = { role: "assistant", provider: model.provider, model: model.id, api: "fixture" as never,
					timestamp: 1, stopReason: "toolUse", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					content: [{ type: "toolCall", id: `submit_${requests}`, name: "submit_result", arguments: { result } as never }] };
				queueMicrotask(() => { stream.push({ type: "done", reason: "toolUse", message }); stream.end(message); });
				return stream;
			} }),
	});
	service.register({ id: "study-sheet-v1", instructions: "Submit the result.", resultSchema: Type.String(),
		validateResult(result) { if (result === "invalid") throw new Error("A required section is missing. Correct the result."); },
	});
	t.after(async () => { await service.dispose(); rmSync(directory, { recursive: true, force: true }); });
	return { service, store, requests: () => requests, start: () => service.start("study-sheet-v1", {
		requestId: "study-sheet-v1:generation_one", input: { generationId: "generation_one", sourceDigest: "sealed_digest", source: { ids: ["evidence_one"] } },
		prompt: "Create the accepted study sheet.", model, purpose: "background", maxTurns: 3,
	}) };
}

test("host admission rejects an unauthorized generation before any provider request", async t => {
	const f = fixture(t, () => { throw new Error("Study sheet automation is disabled"); });
	const task = f.start();
	const outcome = await f.service.wait(task.id);
	assert.equal(outcome.status, "failed");
	assert.equal(f.requests(), 0);
	assert.equal(f.store.get(task.id)?.status, "failed");
	assert.match(outcome.error.message, /automation is disabled/);
});

for (const changed of ["consent", "source digest"] as const) {
	test(`host admission rechecks ${changed} before a correction request`, async t => {
		let allowed = true;
		let checks = 0;
		const f = fixture(t, () => {
			checks++;
			if (!allowed) throw new Error(`The accepted ${changed} changed`);
		}, () => { allowed = false; return "invalid"; });
		const task = f.start();
		const outcome = await f.service.wait(task.id);
		assert.equal(outcome.status, "failed");
		assert.equal(checks, 2);
		assert.equal(f.requests(), 1);
		assert.equal(f.store.get(task.id)?.usage?.inputTokens, 1);
		assert.equal(f.store.get(task.id)?.usage?.outputTokens, 1);
	});
}

test("admission receives a detached deeply frozen accepted authority snapshot", async t => {
	const f = fixture(t, metadata => {
		assert(Object.isFrozen(metadata));
		assert(Object.isFrozen(metadata.model));
		assert(Object.isFrozen(metadata.input));
		const input = metadata.input as { source: { ids: string[] } };
		assert(Object.isFrozen(input.source));
		assert(Object.isFrozen(input.source.ids));
		assert.throws(() => { input.source.ids.push("injected"); }, TypeError);
		assert.throws(() => { metadata.model.id = "replacement"; }, TypeError);
	});
	const task = f.start();
	assert.equal((await f.service.wait(task.id)).status, "succeeded");
	assert.equal(f.requests(), 1);
	assert.equal(f.store.get(task.id)?.model.id, model.id);
	assert.deepEqual((f.store.get(task.id)?.input as { source: { ids: string[] } }).source.ids, ["evidence_one"]);
});

test("cancellation during awaited host admission cannot dispatch after the check resolves", async t => {
	const gate = deferred();
	let admitted = false;
	const f = fixture(t, async () => { admitted = true; await gate.promise; });
	const task = f.start();
	for (let attempt = 0; attempt < 10 && !admitted; attempt++) await tick();
	assert.equal(admitted, true);
	f.service.cancel(task.id);
	assert.equal((await f.service.wait(task.id)).status, "cancelled");
	gate.resolve();
	await tick(); await tick();
	assert.equal(f.requests(), 0);
	assert.equal(f.store.get(task.id)?.status, "cancelled");
});
