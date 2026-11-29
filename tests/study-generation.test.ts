import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { ModelCatalogResponse } from "../src/core/contracts/models.ts";
import type { StudyGeneratedSheet, StudySourceSnapshot, StudyGeneration } from "../src/core/study.ts";
import { createStudyStore } from "../src/store/study.ts";
import { createStudyGenerationService, type StudyGenerationStart } from "../src/server/study/generation.ts";
import { validateStudySheetResult } from "../src/agent/study-sheet-generator.ts";

const model = { provider: "study-fixture", id: "offline" };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const digest = "a".repeat(64);
const source = (): StudySourceSnapshot => ({ schemaVersion: 1, chatId: "chat_fixture", nodeId: "voltage", nodeTitle: "Tension électrique", edges: [],
	sourceDigest: digest, capturedAt: "2026-11-29T12:00:00.000Z", evidence: [{ id: "evidence_voltage", kind: "explanation", messageId: "message_voltage", text: "PRIVATE_LESSON: La tension est une différence de potentiel électrique." }] });
const result = (): StudyGeneratedSheet => ({ title: "Comprendre une tension", objective: "Expliquer une différence de potentiel.", essentialIdea: "Une tension compare deux points.",
	method: "Identifier les deux points, puis préciser le sens de mesure.", workedExample: "Exemple construit : comparer les bornes d’une pile.", pitfalls: ["Confondre tension et courant."],
	recallQuestion: "Entre combien de points mesure-t-on une tension ?", transferExercise: "Comparer deux autres points d’un circuit.",
	cards: [{ question: "Que compare une tension ?", answer: "Le potentiel électrique de deux points.", evidenceIds: ["evidence_voltage"] }] });
function catalog(): ModelCatalogResponse {
	return { models: [{ ...model, name: "Offline model", reasoning: false, input: ["text"], supportedLevels: ["off"], cost: null, contextWindow: 32000, maxTokens: 2048 }],
		providers: [{ id: model.provider, keyPresent: true, envVar: "" }], defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
		slots: { strong: null, cheap: { model }, vision: null } };
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(done => { resolve = done; });
	return { promise, resolve };
}
function fixture(t: TestContext, produce: (context: TranscriptContext, index: number) => unknown | Promise<unknown> = () => result()) {
	const directory = mkdtempSync(join(tmpdir(), "lh-study-generation-"));
	const store = createStudyStore({ directory: join(directory, "study") });
	const proposed = store.proposeCheckpoint(source());
	const checkpoint = store.confirmCheckpoint({ id: proposed.id, expectedRevision: proposed.revision });
	let currentSource: StudySourceSnapshot | null = source();
	const nodeSources = new Map<string, StudySourceSnapshot>();
	const sourceReads = new Map<string, number>();
	let sourceHook: ((context: { nodeId: string; read: number }) => StudySourceSnapshot | Promise<StudySourceSnapshot> | undefined) | undefined;
	let backgroundAllowed = true;
	let providerConnected = true;
	const listing = catalog();
	const calls: Array<{ context: TranscriptContext; background: boolean; maxTokens?: number }> = [];
	const resolvedEvidence: Array<string[] | undefined> = [];
	const createService = () => createStudyGenerationService({
		directory: join(directory, "generation"), store,
		resolveSource(_chatId, nodeId, evidenceIds) {
			resolvedEvidence.push(evidenceIds);
			const read = (sourceReads.get(nodeId) ?? 0) + 1; sourceReads.set(nodeId, read);
			const replacement = sourceHook?.({ nodeId, read }); if (replacement !== undefined) return replacement;
			const current = nodeSources.get(nodeId) ?? currentSource; if (!current) throw new Error("Native source unavailable"); return structuredClone(current);
		},
		backgroundAllowed: () => backgroundAllowed,
		inferenceDeps: { catalog: () => listing, providerKeyPresent: () => providerConnected,
			engineForSpec: (_pin, background) => ({ model: { ...model, api: "fixture" } as never, level: "off", streamFn: (_model, context, options) => {
				const stream = new AssistantMessageEventStream();
				const index = calls.length; calls.push({ context, background, maxTokens: options?.maxTokens });
				const message = (value: unknown, aborted = false): AssistantMessage => ({ role: "assistant", provider: model.provider, model: model.id, api: "fixture" as never, timestamp: 1,
					stopReason: aborted ? "aborted" : "toolUse", usage: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					content: aborted ? [] : [{ type: "toolCall", id: `submit_${index}`, name: "submit_result", arguments: { result: value } as never }] });
				const abort = () => { const output = message(null, true); stream.push({ type: "error", reason: "aborted", error: output }); stream.end(output); };
				options?.signal?.addEventListener("abort", abort, { once: true });
				void Promise.resolve().then(() => produce(context, index)).then(value => {
					if (options?.signal?.aborted) return;
					const output = message(value); stream.push({ type: "done", reason: "toolUse", message: output }); stream.end(output);
				}).finally(() => { options?.signal?.removeEventListener("abort", abort); });
				return stream;
			} }),
		},
	});
	const services: ReturnType<typeof createService>[] = [];
	const service = createService(); services.push(service);
	t.after(async () => { for (const value of services) await value.dispose(); rmSync(directory, { recursive: true, force: true }); });
	const input = (extra: Partial<StudyGenerationStart> = {}): StudyGenerationStart => ({ checkpointId: checkpoint.id,
		expectedCheckpointRevision: checkpoint.revision, expectedSheetRevision: null, requestId: "attempt_one", purpose: "manual", ...extra });
	return { directory, store, service, checkpoint, listing, calls, resolvedEvidence, input,
		setSourceHook(value: typeof sourceHook) { sourceHook = value; },
		setSource(value: StudySourceSnapshot | null) { currentSource = value; }, setBackground(value: boolean) { backgroundAllowed = value; },
		setNodeSource(value: StudySourceSnapshot) { nodeSources.set(value.nodeId, value); },
		setProvider(value: boolean) { providerConnected = value; },
		restart() { const value = createService(); services.push(value); return value; },
	};
}
async function settle(service: ReturnType<typeof createStudyGenerationService>, id: string): Promise<StudyGeneration> {
	for (let attempt = 0; attempt < 100; attempt++) {
		await tick();
		const current = await service.get(id);
		if (current && !["queued", "running"].includes(current.state)) return current;
	}
	throw new Error("Generation did not settle in the offline fixture");
}
function addCheckpoint(f: ReturnType<typeof fixture>, index: number) {
	const snapshot = { ...source(), nodeId: `node_${index}`, nodeTitle: `Étape ${index}`, sourceDigest: index.toString(16).padStart(64, "0") };
	f.setNodeSource(snapshot);
	const proposed = f.store.proposeCheckpoint(snapshot);
	return f.store.confirmCheckpoint({ id: proposed.id, expectedRevision: proposed.revision });
}

test("confirmed source generates a persisted practical sheet with sealed provenance and bounded native model options", async t => {
	const f = fixture(t);
	const accepted = await f.service.start(f.input());
	const completed = await settle(f.service, accepted.id);
	assert.equal(completed.state, "ready", JSON.stringify(JSON.parse(readFileSync(join(f.directory, "generation", "tasks", `${accepted.taskId}.json`), "utf8")).error)); assert(completed.appliedSheetId);
	const sheet = f.store.getSheet(completed.appliedSheetId)!;
	assert.deepEqual(sheet.content, (({ cards: _cards, ...content }) => content)(result()));
	assert.equal(sheet.source.sourceDigest, digest); assert.equal(sheet.checkpointId, f.checkpoint.id);
	assert.equal(f.calls.length, 1); assert.equal(f.calls[0]?.background, false); assert.equal(f.calls[0]?.maxTokens, 2048);
	assert(f.resolvedEvidence.length >= 3); assert(f.resolvedEvidence.every(ids => JSON.stringify(ids) === '["evidence_voltage"]'));
	const ledger = readFileSync(join(f.directory, "generation", "usage.jsonl"), "utf8");
	assert(!ledger.includes("PRIVATE_LESSON")); assert(ledger.includes(model.id));
});

test("retries reuse durable acceptance without another model call and reject conflicting request reuse", async t => {
	const f = fixture(t);
	const initial = await f.service.start(f.input());
	const completed = await settle(f.service, initial.id);
	const replay = await f.service.start(f.input());
	assert.equal(replay.id, completed.id); assert.equal(replay.appliedSheetVersion, 1); assert.equal(f.calls.length, 1);
	await assert.rejects(f.service.start(f.input({ expectedSheetRevision: 9 })), /different work/);
	assert.equal(f.store.getSheetHistory(completed.appliedSheetId!).total, 1);
});

test("missing model blocks durably and connecting it later does not start work implicitly", async t => {
	const f = fixture(t); f.listing.slots.cheap = null;
	const blocked = await f.service.start(f.input());
	assert.equal(blocked.state, "blocked"); assert.equal(blocked.error?.code, "model_required");
	f.listing.slots.cheap = { model };
	await f.service.reconcile();
	assert.equal((await f.service.start(f.input())).state, "blocked"); assert.equal(f.calls.length, 0);
	const explicit = await f.service.start(f.input({ requestId: "attempt_explicit" }));
	assert.equal((await settle(f.service, explicit.id)).state, "ready"); assert.equal(f.calls.length, 1);
});

test("automation is off by default; enabled automation retains native background purpose and consent gate", async t => {
	const f = fixture(t);
	const blocked = await f.service.start(f.input({ purpose: "automatic" }));
	assert.equal(blocked.error?.code, "automation_disabled"); assert.equal(f.calls.length, 0);
	f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: true });
	f.setBackground(false);
	const consent = await f.service.start(f.input({ purpose: "automatic", requestId: "attempt_consent" }));
	assert.equal(consent.error?.code, "background_consent_required"); assert.equal(f.calls.length, 0);
	f.setBackground(true);
	const accepted = await f.service.start(f.input({ purpose: "automatic", requestId: "attempt_allowed" }));
	assert.equal((await settle(f.service, accepted.id)).state, "ready"); assert.equal(f.calls[0]?.background, true);
});

for (const changed of ["consent", "source", "model", "provider authority"] as const) {
	test(`a changed ${changed} blocks the next generation request without a fallback`, async t => {
		let change!: () => void;
		const f = fixture(t, () => { change(); return { ...result(), cards: [{ ...result().cards[0], evidenceIds: ["not_accepted"] }] }; });
		f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: true });
		change = () => {
			if (changed === "consent") f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: false });
			else if (changed === "source") f.setSource({ ...source(), sourceDigest: "b".repeat(64) });
			else if (changed === "provider authority") f.setProvider(false);
			else {
				f.listing.models.push({ ...f.listing.models[0]!, id: "another-model" });
				f.listing.slots.cheap = { model: { ...model, id: "another-model" } };
			}
		};
		const accepted = await f.service.start(f.input({ purpose: "automatic" }));
		const completed = await settle(f.service, accepted.id);
		assert.equal(completed.state, "failed"); assert.equal(f.calls.length, 1); assert.equal(f.store.listSheets().total, 0);
	});
}

test("independent profiles cannot read each other's generations or generated sheets", async t => {
	const owner = fixture(t), other = fixture(t);
	const accepted = await owner.service.start(owner.input()); const completed = await settle(owner.service, accepted.id);
	assert(completed.appliedSheetId);
	assert.equal(await other.service.get(accepted.id), null);
	assert.equal(other.store.getSheet(completed.appliedSheetId), null);
	assert.equal(other.store.listSheets().total, 0); assert.equal(other.calls.length, 0);
});

for (const read of [2, 3]) {
	test(`a cheap-slot change during source wait ${read} cannot dispatch the previous model`, async t => {
		const f = fixture(t), entered = deferred<void>(), release = deferred<StudySourceSnapshot>();
		f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: true });
		f.setSourceHook(context => {
			if (context.nodeId === "voltage" && context.read === read) { entered.resolve(); return release.promise; }
			return undefined;
		});
		const starting = f.service.start(f.input({ purpose: "automatic" }));
		await entered.promise;
		f.listing.models.push({ ...f.listing.models[0]!, id: "replacement" });
		f.listing.slots.cheap = { model: { ...model, id: "replacement" } };
		release.resolve(source());
		const accepted = await starting, completed = await settle(f.service, accepted.id);
		assert.equal(f.calls.length, 0); assert.equal(completed.error?.code, "model_changed"); assert.equal(f.store.listSheets().total, 0);
	});
}

test("background consent withdrawn during final source IO is rechecked before dispatch", async t => {
	const f = fixture(t), entered = deferred<void>(), release = deferred<StudySourceSnapshot>();
	f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: true });
	f.setSourceHook(context => {
		if (context.nodeId === "voltage" && context.read === 3) { entered.resolve(); return release.promise; }
		return undefined;
	});
	const starting = f.service.start(f.input({ purpose: "automatic" }));
	await entered.promise; f.setBackground(false); release.resolve(source());
	const accepted = await starting, completed = await settle(f.service, accepted.id);
	assert.equal(f.calls.length, 0); assert.equal(completed.error?.code, "background_consent_required");
});

test("cancellation is durable before an already successful worker can finish publication", async t => {
	const f = fixture(t), entered = deferred<void>(), release = deferred<StudySourceSnapshot>();
	f.setSourceHook(context => {
		if (context.nodeId === "voltage" && context.read === 4) { entered.resolve(); return release.promise; }
		return undefined;
	});
	const accepted = await f.service.start(f.input()); await entered.promise;
	const task = JSON.parse(readFileSync(join(f.directory, "generation", "tasks", `${accepted.taskId}.json`), "utf8"));
	assert.equal(task.status, "succeeded"); assert.equal(f.store.getGeneration(accepted.id)?.state, "running");
	let cancelled = false;
	const cancelling = f.service.cancel(accepted.id).then(outcome => { cancelled = true; return outcome; });
	try {
		await tick();
		assert.equal(cancelled, true, "Cancellation must not wait for publication source IO");
		assert.equal(f.store.getGeneration(accepted.id)?.state, "cancelled");
		assert.equal((await cancelling).state, "cancelled");
	} finally { release.resolve(source()); await Promise.allSettled([cancelling]); }
	await tick(); await tick();
	assert.equal((await f.service.get(accepted.id))?.state, "cancelled");
	assert.equal(f.store.listSheets().total, 0); assert.equal(f.calls.length, 1);
});

test("cancelling a previously published generation never removes or rewrites its sheet", async t => {
	const f = fixture(t);
	const accepted = await f.service.start(f.input()), completed = await settle(f.service, accepted.id);
	const cancelled = await f.service.cancel(accepted.id);
	assert.equal(cancelled.state, "ready"); assert.equal(cancelled.appliedSheetId, completed.appliedSheetId);
	assert.equal(f.store.listSheets().total, 1); assert.equal(f.store.getSheetHistory(completed.appliedSheetId!).total, 1);
});

test("a second checkpoint waits without model work until the active generation finishes", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, () => gate.promise);
	const first = await f.service.start(f.input()); await tick();
	const otherSource = { ...source(), nodeId: "current", nodeTitle: "Courant", sourceDigest: "b".repeat(64) };
	const proposed = f.store.proposeCheckpoint(otherSource);
	const other = f.store.confirmCheckpoint({ id: proposed.id, expectedRevision: proposed.revision }); f.setNodeSource(otherSource);
	const waiting = await f.service.start(f.input({ checkpointId: other.id, expectedCheckpointRevision: other.revision, requestId: "attempt_two" }));
	assert.equal(waiting.state, "queued"); assert.equal(waiting.taskId, undefined); assert.equal(f.calls.length, 1);
	gate.resolve(result()); await settle(f.service, first.id);
	assert.equal((await settle(f.service, waiting.id)).state, "ready"); assert.equal(f.calls.length, 2);
});

test("queued GET does not start inference, and automatic completion callbacks drain the FIFO without polling", async t => {
	const modelResult = deferred<unknown>(), publicationEntered = deferred<void>(), publication = deferred<StudySourceSnapshot>();
	const f = fixture(t, (_context, index) => index === 0 ? modelResult.promise : result());
	f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: true });
	f.setSourceHook(context => {
		if (context.nodeId === "voltage" && context.read === 4) { publicationEntered.resolve(); return publication.promise; }
		return undefined;
	});
	const first = await f.service.start(f.input({ purpose: "automatic" })); await tick();
	const checkpoint = addCheckpoint(f, 1);
	const second = await f.service.start(f.input({ checkpointId: checkpoint.id, expectedCheckpointRevision: checkpoint.revision, requestId: "without_polling", purpose: "automatic" }));
	assert.equal(second.taskId, undefined); assert.equal(f.calls.length, 1);
	modelResult.resolve(result()); await publicationEntered.promise;
	try {
		assert.equal((await f.service.get(second.id))?.state, "queued");
		for (let attempt = 0; attempt < 5; attempt++) await tick();
		assert.equal(f.calls.length, 1, "A read must not admit another model task");
	} finally { publication.resolve(source()); }
	// Observe the store directly: no GET, explicit reconcile or other action is
	// allowed to become the trigger for the second already-accepted generation.
	for (let attempt = 0; attempt < 100 && f.store.getGeneration(second.id)?.state !== "ready"; attempt++) await tick();
	assert.equal(f.store.getGeneration(first.id)?.state, "ready");
	assert.equal(f.store.getGeneration(second.id)?.state, "ready");
	assert.deepEqual(f.store.getGeneration(second.id)?.result?.cards, result().cards);
	assert.equal(f.store.listSheets().total, 2); assert.equal(f.calls.length, 2);
});

test("the persistent FIFO accepts ten waiters, deduplicates checkpoints and cancels pending work without inference", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, (_context, index) => index === 0 ? gate.promise : result());
	const active = await f.service.start(f.input()); await tick();
	const pending: StudyGeneration[] = [];
	for (let index = 1; index <= 10; index++) {
		const checkpoint = addCheckpoint(f, index);
		const item = await f.service.start(f.input({ checkpointId: checkpoint.id, expectedCheckpointRevision: checkpoint.revision, requestId: `queued_${index}` }));
		assert.equal(item.state, "queued"); assert.equal(item.taskId, undefined); pending.push(item);
	}
	const same = await f.service.start(f.input({ checkpointId: pending[0]!.checkpointId, expectedCheckpointRevision: pending[0]!.sourceRevision, requestId: "duplicate_checkpoint" }));
	assert.equal(same.id, pending[0]!.id);
	const extra = addCheckpoint(f, 11);
	const full = await f.service.start(f.input({ checkpointId: extra.id, expectedCheckpointRevision: extra.revision, requestId: "queue_full" }));
	assert.equal(full.state, "blocked"); assert.equal(full.error?.code, "queue_full"); assert.equal(f.calls.length, 1);
	const metadata = join(f.directory, "generation", "queue", `${pending[0]!.id}.json`);
	assert.equal(statSync(metadata).mode & 0o777, 0o600);
	assert(!readFileSync(metadata, "utf8").includes("PRIVATE_LESSON"));
	assert.equal((await f.service.cancel(pending[4]!.id)).state, "cancelled"); assert.equal(f.calls.length, 1);
	gate.resolve(result()); await settle(f.service, active.id);
	for (const item of pending.filter((_, index) => index !== 4)) assert.equal((await settle(f.service, item.id)).state, "ready");
	assert.equal(f.calls.length, 10);
	const order = f.calls.map(call => {
		const prompt = call.context.messages.find(message => message.role === "user")?.content;
		assert.equal(typeof prompt, "string");
		return JSON.parse((prompt as string).match(/^Accepted chapter: (.+)\.$/m)![1]!);
	});
	assert.deepEqual(order, ["Tension électrique", ...[1, 2, 3, 4, 6, 7, 8, 9, 10].map(index => `Étape ${index}`)]);
});

test("disabling automation blocks pending checkpoints before their model work begins", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, () => gate.promise);
	const active = await f.service.start(f.input()); await tick();
	f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: true });
	const other = addCheckpoint(f, 1);
	const pending = await f.service.start(f.input({ checkpointId: other.id, expectedCheckpointRevision: other.revision, requestId: "pending_auto", purpose: "automatic" }));
	assert.equal(pending.state, "queued"); assert.equal(pending.taskId, undefined);
	f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: false });
	await f.service.reconcile();
	assert.equal((await f.service.get(pending.id))?.error?.code, "automation_disabled"); assert.equal(f.calls.length, 1);
	gate.resolve(result()); await settle(f.service, active.id); await tick(); assert.equal(f.calls.length, 1);
});

for (const changed of ["model", "background consent", "source", "sheet revision"] as const) {
	test(`queued admission revalidates ${changed} before starting a native task`, async t => {
		const gate = deferred<unknown>(); const f = fixture(t, () => gate.promise);
		const active = await f.service.start(f.input()); await tick();
		f.store.updatePreferences({ expectedRevision: f.store.getPreferences().revision, automaticGeneration: true });
		const checkpoint = addCheckpoint(f, 1);
		let sheetId: string | undefined;
		if (changed === "sheet revision") {
			const prepared = f.store.acceptGeneration({ checkpointId: checkpoint.id, sourceDigest: checkpoint.source.sourceDigest, sourceRevision: checkpoint.revision,
				expectedSheetRevision: null, attemptId: "prepared_sheet", purpose: "manual" }).generation;
			sheetId = f.store.commitGeneratedSheet({ generationId: prepared.id, result: result(), currentSourceDigest: checkpoint.source.sourceDigest }).sheet!.id;
		}
		const pending = await f.service.start(f.input({ checkpointId: checkpoint.id, expectedCheckpointRevision: checkpoint.revision,
			expectedSheetRevision: sheetId ? f.store.getSheet(sheetId)!.revision : null, regenerate: changed === "sheet revision",
			requestId: "waiting_revalidation", purpose: changed === "sheet revision" ? "manual" : "automatic" }));
		assert.equal(pending.state, "queued"); assert.equal(pending.taskId, undefined);
		if (changed === "model") {
			f.listing.models.push({ ...f.listing.models[0]!, id: "another-model" });
			f.listing.slots.cheap = { model: { ...model, id: "another-model" } };
		} else if (changed === "background consent") f.setBackground(false);
		else if (changed === "source") f.setNodeSource({ ...checkpoint.source, sourceDigest: "c".repeat(64) });
		else {
			const sheet = f.store.getSheet(sheetId!)!;
			f.store.editSheet({ id: sheet.id, expectedRevision: sheet.revision, content: { ...sheet.content, title: "Édition manuelle" } });
		}
		gate.resolve(result()); await settle(f.service, active.id);
		const stopped = await settle(f.service, pending.id);
		assert.equal(stopped.state, "blocked"); assert.equal(stopped.taskId, undefined); assert.equal(f.calls.length, 1);
		const expected = changed === "model" ? "model_changed" : changed === "background consent" ? "background_consent_required" : changed === "source" ? "source_changed" : "sheet_changed";
		assert.equal(stopped.error?.code, expected);
	});
}

test("restart preserves queue history but interrupts active and pending work without replay", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, () => gate.promise);
	const active = await f.service.start(f.input()); await tick();
	const other = addCheckpoint(f, 1);
	const pending = await f.service.start(f.input({ checkpointId: other.id, expectedCheckpointRevision: other.revision, requestId: "pending_reboot" }));
	assert.equal(pending.taskId, undefined); assert.equal(f.calls.length, 1);
	await f.service.dispose();
	const restarted = f.restart();
	assert.equal((await restarted.get(active.id))?.state, "interrupted");
	assert.equal((await restarted.get(pending.id))?.state, "interrupted");
	await restarted.reconcile(); await tick(); assert.equal(f.calls.length, 1);
	assert(readdirSync(join(f.directory, "generation", "queue")).includes(`${pending.id}.json`));
	gate.resolve(result());
});

test("corrupt pending admission is an observable storage error and remains cancellable without inference", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, () => gate.promise);
	const active = await f.service.start(f.input()); await tick();
	const checkpoint = addCheckpoint(f, 1);
	const pending = await f.service.start(f.input({ checkpointId: checkpoint.id, expectedCheckpointRevision: checkpoint.revision, requestId: "pending_corrupt" }));
	writeFileSync(join(f.directory, "generation", "queue", `${pending.id}.json`), "broken json");
	await assert.rejects(f.service.get(pending.id), /queue could not be read/);
	assert.equal(f.calls.length, 1);
	assert.equal((await f.service.cancel(pending.id)).state, "cancelled");
	gate.resolve(result()); await settle(f.service, active.id); assert.equal(f.calls.length, 1);
});

test("source changes after the model starts preserve its result without publishing a stale sheet", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, () => gate.promise);
	const accepted = await f.service.start(f.input()); await tick();
	f.setSource({ ...source(), sourceDigest: "b".repeat(64) }); gate.resolve(result());
	const completed = await settle(f.service, accepted.id);
	assert.equal(completed.state, "ready"); assert.equal(completed.error?.code, "source_changed");
	assert.deepEqual(completed.result, result()); assert.equal(completed.appliedSheetId, undefined); assert.equal(f.store.listSheets().total, 0);
});

test("disappearing native sources preserve the generated result and prevent publication", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, () => gate.promise);
	const accepted = await f.service.start(f.input()); await tick(); f.setSource(null); gate.resolve(result());
	const completed = await settle(f.service, accepted.id);
	assert.equal(completed.error?.code, "source_changed"); assert.deepEqual(completed.result, result()); assert.equal(f.store.listSheets().total, 0);
});

test("editing a published sheet during regeneration is never overwritten by the late model result", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, (_context, index) => index === 0 ? result() : gate.promise);
	const first = await f.service.start(f.input()); const completed = await settle(f.service, first.id);
	const original = f.store.getSheet(completed.appliedSheetId!)!;
	const next = await f.service.start(f.input({ requestId: "attempt_regenerate", expectedSheetRevision: original.revision, regenerate: true })); await tick();
	const edited = f.store.editSheet({ id: original.id, expectedRevision: original.revision, content: { ...original.content, title: "Mon titre personnel" } });
	gate.resolve({ ...result(), title: "Nouveau titre IA" });
	const late = await settle(f.service, next.id);
	assert.equal(late.state, "ready"); assert.equal(late.error?.code, "sheet_changed"); assert.equal(f.store.getSheet(original.id)?.revision, edited.revision);
	assert.equal(f.store.getSheet(original.id)?.content.title, "Mon titre personnel");
});

test("restart interrupts unfinished generation without replaying model work", async t => {
	const gate = deferred<unknown>(); const f = fixture(t, () => gate.promise);
	const first = await f.service.start(f.input()); await tick(); assert.equal(f.calls.length, 1);
	await f.service.dispose(); const restarted = f.restart();
	const previous = await restarted.get(first.id);
	assert.equal(previous?.state, "interrupted"); assert.equal(f.calls.length, 1);
	assert.equal((await restarted.start(f.input())).state, "interrupted"); assert.equal(f.calls.length, 1);
	gate.resolve(result());
});

test("successful native result is reconciled after application storage failure without another inference", async t => {
	const f = fixture(t);
	const commit = f.store.commitGeneratedSheet.bind(f.store);
	let failed = true;
	f.store.commitGeneratedSheet = input => { if (failed) throw new Error("Synthetic application storage failure"); return commit(input); };
	const first = await f.service.start(f.input());
	for (let attempt = 0; attempt < 10 && f.calls.length === 0; attempt++) await tick();
	await tick(); await tick();
	await assert.rejects(f.service.get(first.id), /Synthetic application storage/);
	await f.service.dispose(); failed = false;
	const restarted = f.restart(); const recovered = await restarted.get(first.id);
	assert.equal(recovered?.state, "ready"); assert(recovered?.appliedSheetId); assert.equal(f.calls.length, 1);
	assert.equal(readdirSync(join(f.directory, "generation", "tasks")).filter(name => name.endsWith(".json")).length, 1);
});

test("generated recall cards cannot cite unrelated evidence or duplicate questions", () => {
	assert.throws(() => validateStudySheetResult({ ...result(), cards: [{ ...result().cards[0], evidenceIds: ["foreign_evidence"] }] }, source()), /outside/);
	assert.throws(() => validateStudySheetResult({ ...result(), cards: [result().cards[0], result().cards[0]] }, source()), /duplicate/);
	assert.throws(() => validateStudySheetResult({ ...result(), objective: "  " }, source()), /whitespace/);
});
