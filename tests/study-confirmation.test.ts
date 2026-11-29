import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { createStudyStore } from "../src/store/study.ts";
import { createStudyCheckpointConfirmation } from "../src/server/study/confirmation.ts";
import type { StudySourceSnapshot } from "../src/core/study.ts";

const source: StudySourceSnapshot = { schemaVersion: 1, chatId: "chat_one", nodeId: "voltage", nodeTitle: "Voltage", sourceDigest: "a".repeat(64), capturedAt: "2026-11-29T10:00:00.000Z", edges: [], evidence: [{ id: "evidence_one", kind: "explanation", messageId: "native_one", text: "A voltage explanation." }] };

it("acknowledges durable confirmation when generation fails, without fake readiness or replay", async () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-confirmation-"));
	try {
		const store = createStudyStore({ directory });
		store.updatePreferences({ expectedRevision: 1, automaticGeneration: true });
		const checkpoint = store.proposeCheckpoint(source);
		let attempts = 0;
		const confirm = createStudyCheckpointConfirmation({ store, inspectSource: () => ({ status: "current" }), startGeneration: async () => { attempts++; throw new Error("Synthetic private queue failure"); } });
		const accepted = await confirm(checkpoint.id, checkpoint.revision, "en");
		assert.equal(accepted.status, "confirmed");
		assert.equal(accepted.revision, checkpoint.revision + 1);
		assert.equal(accepted.generationProblem?.code, "generation_unavailable");
		assert.equal(JSON.stringify(accepted).includes("Synthetic private"), false);
		assert.equal(store.getCheckpoint(checkpoint.id)?.revision, accepted.revision);
		assert.equal(store.listGenerations().total, 0);
		assert.equal(store.listSheets().total, 0);
		assert.equal(attempts, 1);
		await assert.rejects(confirm(checkpoint.id, checkpoint.revision), error => !!error && typeof error === "object" && "code" in error && error.code === "conflict");
		assert.equal(attempts, 1);
	} finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

it("never confirms a stale source or queues generation when automation is disabled", async () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-confirmation-"));
	try {
		const store = createStudyStore({ directory }); const checkpoint = store.proposeCheckpoint(source);
		let stale = true, attempts = 0;
		const confirm = createStudyCheckpointConfirmation({ store, inspectSource: () => ({ status: stale ? "stale" : "current" }), startGeneration: async () => { attempts++; } });
		await assert.rejects(confirm(checkpoint.id, checkpoint.revision), error => !!error && typeof error === "object" && "code" in error && error.code === "source_stale");
		assert.equal(store.getCheckpoint(checkpoint.id)?.status, "proposed");
		stale = false;
		assert.equal((await confirm(checkpoint.id, checkpoint.revision)).status, "confirmed");
		assert.equal(attempts, 0);
	} finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
