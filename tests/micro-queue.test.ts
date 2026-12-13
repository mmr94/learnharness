import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createMicroReviewQueue } from "../src/server/study/micro-queue.ts";
import type { AutomaticCardInput } from "../src/server/study/automatic-card-import.ts";

const user = (id: string, text = "four") => ({ role: "user" as const, id, text });
const teacher = (id: string) => ({ role: "assistant" as const, id, text: "Two plus one makes three." });
type Message = ReturnType<typeof user | typeof teacher>;
function fixture(t: TestContext) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-micro-queue-"));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const chats: Record<string, Message[]> = { first: [user("u"), teacher("a")] };
	let time = 0;
	const cards = new Map<string, AutomaticCardInput>();
	const calls: string[][] = [];
	const deps: Parameters<typeof createMicroReviewQueue>[0] = {
		directory, now: () => time, enabled: () => true,
		messages: (chatId, from = 0) => chats[chatId]?.slice(from) ?? null,
		async analyze(messages) {
			calls.push(messages.map(m => m.id));
			const learner = messages.find(m => m.role === "user");
			return [{ messageId: messages.at(-1)!.id, notion: "Addition", question: "2+1?", answer: "3",
				...(learner ? { error: learner.text, errorMessageId: learner.id } : {}) }];
		},
		async admit() {},
		async publish(input) { cards.set(input.id, input); },
		async activeCards() { return [...cards.values()]; },
	};
	return { chats, cards, calls, deps, advance(ms = 120_000) { time += ms; }, open: () => createMicroReviewQueue(deps) };
}

test("debounces new turns across restart, excluding old history and retaining unanswered tails", async t => {
	const f = fixture(t);
	const q = f.open();
	q.enqueue("first", 1);
	f.advance(119_999);
	f.chats.first!.push(user("b"));
	q.enqueue("first", 2);
	f.advance(1);
	await q.drain();
	assert.equal(f.calls.length, 0);
	f.advance();
	const recovered = f.open();
	await Promise.all([recovered.drain(), recovered.drain()]);
	assert.deepEqual(f.calls, [["a"]]);
	f.advance(86_400_000);
	f.chats.first!.push(teacher("c"));
	recovered.enqueue("first", 3);
	f.advance();
	await recovered.drain();
	assert.deepEqual(f.calls, [["a"], ["b", "c"]]);
	recovered.enqueue("first", 1);
	assert.equal(recovered.status().pending, 0);
	assert.equal(f.cards.size, 1);
	assert.equal(fs.statSync(path.join(f.deps.directory, "micro-reviews.json")).mode & 0o777, 0o600);
});

test("checkpoint before publication survives lost acknowledgment; retries reuse the original intent", async t => {
	const f = fixture(t);
	const attempts: AutomaticCardInput[] = [];
	f.deps.publish = async input => {
		attempts.push(input);
		f.cards.set(input.id, input);
		if (attempts.length === 1) throw new Error("lost acknowledgment");
	};
	const q = f.open();
	q.enqueue("first", 0);
	f.advance();
	await q.drain();
	assert.equal(q.status().pending, 1);
	f.advance(60_000);
	const next = f.open();
	await next.drain();
	assert.equal(f.calls.length, 1);
	assert.equal(attempts.length, 2);
	assert.deepEqual(attempts[0], attempts[1]);
	assert.equal(f.cards.size, 1);
	assert.equal(next.status().errors, 1);
	assert.equal(next.status().pending, 0);
});

test("stale sources, disabled account and revocation during inference cannot create cards", async t => {
	for (const mode of ["source", "disabled", "cancel", "permission"]) {
		const f = fixture(t);
		const q = f.open();
		const original = f.deps.analyze;
		f.deps.analyze = async (messages, signal) => {
			if (mode === "source") delete f.chats.first;
			if (mode === "disabled") f.deps.enabled = () => false;
			if (mode === "cancel") q.cancel();
			if (mode === "permission") f.deps.admit = async () => { throw new Error("revoked"); };
			return original(messages, signal);
		};
		q.enqueue("first", 0);
		f.advance();
		await q.drain();
		assert.equal(f.cards.size, 0, mode);
		assert.equal(q.status().pending, mode === "permission" ? 1 : 0, mode);
	}
});

test("gateway jobs stay bound to the initial account across restarts and asynchronous calls", async t => {
	for (const phase of ["expired", "replaced", "inference", "admission", "publishing"]) {
		const f = fixture(t);
		let account: string | null = "original";
		f.deps.authority = () => account;
		f.open().enqueue("first", 0);
		f.advance();
		if (phase === "expired") account = null;
		if (phase === "replaced") account = "other";
		const analyze = f.deps.analyze;
		if (phase === "inference") f.deps.analyze = async (...args) => {
			const result = await analyze(...args);
			account = "other";
			return result;
		};
		if (phase === "admission") f.deps.admit = async () => { account = null; };
		if (phase === "publishing") f.deps.publish = async (input, check) => {
			account = null;
			check?.();
			f.cards.set(input.id, input);
		};
		await f.open().drain();
		assert.equal(f.calls.length, ["expired", "replaced"].includes(phase) ? 0 : 1, phase);
		assert.equal(f.cards.size, 0, phase);
		assert.equal(f.open().status().pending, 1, phase);
	}
});

test("retry budget persists across restarts without serializing provider error details", async t => {
	const f = fixture(t);
	let attempts = 0;
	f.deps.analyze = async () => { attempts++; throw new Error("provider-sensitive-detail"); };
	f.open().enqueue("first", 0);
	for (const wait of [120_000, 60_000, 300_000, 86_400_000]) {
		f.advance(wait);
		await f.open().drain();
	}
	assert.equal(attempts, 3);
	assert.equal(f.open().status().failed, 1);
	assert.doesNotMatch(fs.readFileSync(path.join(f.deps.directory, "micro-reviews.json"), "utf8"), /provider-sensitive-detail/);
});

test("same card in another chat uses latest verified error, respects edited text and deletion", async t => {
	const f = fixture(t);
	f.chats.next = [user("u2", "five"), teacher("a2")];
	const q = f.open();
	for (const chat of ["first", "next"]) {
		q.enqueue(chat, 0);
		f.advance();
		await q.drain();
	}
	assert.equal(f.cards.size, 1);
	const initial = [...f.cards.values()][0]!;
	initial.question = "Edited";
	assert.deepEqual(await q.notions(), [{ ...initial, chatId: "next", messageId: "a2", recordedAt: 240_000, error: "five" }]);
	f.chats.next[0] = user("u2", "changed");
	assert.equal((await q.notions())[0]?.error, undefined);
	delete f.chats.next;
	assert.equal((await q.notions())[0]?.chatId, "first");
	f.cards.clear();
	assert.deepEqual(await q.notions(), []);
});

test("an unwritable ledger stops scheduling the expired job until a new turn", async t => {
	const f = fixture(t);
	const q = f.open();
	q.enqueue("first", 0);
	const file = path.join(f.deps.directory, "micro-reviews.json");
	f.deps.analyze = async () => {
		fs.chmodSync(file, 0o644);
		throw new Error("failure");
	};
	f.advance();
	await assert.rejects(q.drain(), /Invalid micro-review ledger/);
	assert.equal(f.cards.size, 0);
});
