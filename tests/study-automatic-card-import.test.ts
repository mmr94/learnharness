import assert from "node:assert/strict";
import { test } from "node:test";
import { createAutomaticCardImporter } from "../src/server/study/automatic-card-import.ts";

const card = { id: "intent-1", chatId: "chat-1", messageId: "msg-1", notion: "Courant", question: "Unité SI ?", answer: "Ampère" };

test("automatic card handoff snapshots the source, checks receipts and reacquires the host after deactivation", async () => {
	let active = true;
	let response: unknown = { id: card.id };
	let calls = 0;
	const send = createAutomaticCardImporter(async () => {
		if (!active) throw new Error("Disabled");
		return { async call(plugin, operation, input) {
			assert.equal(plugin, "flashcards");
			assert.equal(operation, "import-automatic-card");
			assert.deepEqual(input, card);
			calls++;
			return response;
		} };
	});
	const mutable = { ...card };
	const pending = send(mutable);
	mutable.question = "Changed";
	await pending;
	response = { id: "another-intent" };
	await assert.rejects(send(card), /acknowledge/);
	active = false;
	await assert.rejects(send(card), /Disabled/);
	assert.equal(calls, 2);
});
