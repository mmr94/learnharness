import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, type TestContext } from "node:test";
import { createReviewVariantHistory } from "../src/store/review-variants.ts";

const hash = "a".repeat(64), other = "b".repeat(64);
const item = { hash, prompt: "Quelle est la tension ?" };
const max = 2 * 1024 * 1024;
function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-variants-"));
	t.after(() => fs.rmSync(root, { force: true, recursive: true }));
	const directory = path.join(root, "study");
	const file = path.join(directory, "review-variant-history.json");
	const open = () => createReviewVariantHistory(directory);
	return { directory, file, open, history: open() };
}

it("keeps the most recent six distinct prompts per exact card and profile across restarts", t => {
	const a = fixture(t), b = fixture(t);
	const second = a.open();
	assert.deepEqual(a.history.previous(hash), []);
	assert.equal(fs.existsSync(a.directory), false);
	const prompts = Array.from({ length: 8 }, (_, i) => ({ hash, prompt: `Énoncé ${i} ?` }));
	a.history.remember(prompts);
	second.remember([{ ...item, hash: other }, prompts[4]!]);
	const expected = [4, 7, 6, 5, 3, 2].map(i => prompts[i]!.prompt);
	assert.deepEqual(a.history.previous(hash), expected);
	assert.deepEqual(a.open().previous(other), [item.prompt]);
	assert.deepEqual(b.history.previous(hash), []);
	const saved = fs.statSync(a.file);
	assert.equal(saved.mode & 0o777, 0o600);
	assert.equal(fs.statSync(a.directory).mode & 0o777, 0o700);
	second.remember([{ ...item, hash: other }, prompts[4]!]);
	assert.equal(fs.statSync(a.file).ino, saved.ino);
	assert.deepEqual(fs.readdirSync(a.directory), ["review-variant-history.json"]);
	assert.deepEqual(JSON.parse(fs.readFileSync(a.file, "utf8")), {
		version: 1, items: [prompts[4], { ...item, hash: other }, ...expected.slice(1).map(prompt => ({ hash, prompt }))],
	});
});

it("rejects malformed entries and metadata without partly committing a batch", t => {
	const { history, file } = fixture(t);
	history.remember([{ hash, prompt: "x".repeat(500) }]);
	const saved = fs.readFileSync(file);
	for (const bad of [hash.toUpperCase(), "../file", "x", hash + "0", ""]) {
		assert.throws(() => history.previous(bad));
		assert.throws(() => history.remember([{ hash: bad, prompt: "hello" }]));
	}
	for (const bad of [{ prompt: "" }, { prompt: "   " }, { prompt: "x".repeat(501) }, { grade: 1 }, { id: "real-id" }])
		assert.throws(() => history.remember([item, { ...item, ...bad }]));
	assert.deepEqual(fs.readFileSync(file), saved);
});

it("evicts only the oldest entries to fit two MiB, counting escaped UTF-8 bytes", t => {
	const { history, file, open } = fixture(t);
	const items = Array.from({ length: 1500 }, (_, i) => ({
		hash: i.toString(16).padStart(64, "0"), prompt: "漢".repeat(498) + '"\n',
	}));
	history.remember(items);
	const saved = fs.readFileSync(file);
	assert.ok(saved.length <= max);
	const retained = JSON.parse(saved.toString()).items;
	assert.deepEqual(retained, items.slice(-retained.length).reverse());
	assert.ok(retained.length < items.length && retained.length > 0);
	assert.ok(saved.length + Buffer.byteLength(JSON.stringify(items[0])) + 1 > max);
	assert.deepEqual(open().previous(items[0]!.hash), []);
	assert.deepEqual(open().previous(items.at(-1)!.hash), [items.at(-1)!.prompt]);
});

it("never resets malformed, oversized or non-UTF-8 history and keeps parser errors private", t => {
	const { history, file } = fixture(t);
	history.remember([item]);
	const json = fs.readFileSync(file, "utf8");
	const encode = (items: unknown[]) => JSON.stringify({ version: 1, items });
	for (const malformed of [
		'{"private-prompt"', "null", "[]", '{"version":2,"items":[]}', '{"version":1,"items":[],"extra":1}',
		encode([{ ...item, prompt: " " }]), encode([{ ...item, id: "private-prompt" }]), encode([item, item]),
		encode(Array.from({ length: 7 }, (_, i) => ({ hash, prompt: String(i) }))),
		json + " ".repeat(max + 1 - Buffer.byteLength(json)),
		Buffer.concat([Buffer.from(json.split(item.prompt)[0]!), Buffer.from([255]), Buffer.from(json.split(item.prompt)[1]!)]),
	]) {
		fs.writeFileSync(file, malformed);
		assert.throws(() => history.previous(hash), { message: "Invalid review history" });
		assert.throws(() => history.remember([{ ...item, hash: other }]), { message: "Invalid review history" });
		assert.deepEqual(fs.readFileSync(file), Buffer.from(malformed));
	}
});

it("refuses shared files, hard links and symlinks to another profile for both reads and writes", t => {
	const a = fixture(t), b = fixture(t);
	b.history.remember([item]);
	const saved = fs.readFileSync(b.file);
	const blocked = () => {
		assert.throws(() => a.history.previous(hash));
		assert.throws(() => a.history.remember([{ hash, prompt: "edited" }]));
		assert.deepEqual(fs.readFileSync(b.file), saved);
	};
	fs.symlinkSync(b.directory, a.directory);
	blocked();
	fs.unlinkSync(a.directory);
	fs.mkdirSync(a.directory, { mode: 0o700 });
	fs.symlinkSync(b.file, a.file);
	blocked();
	assert.ok(fs.lstatSync(a.file).isSymbolicLink());
	fs.unlinkSync(a.file);
	fs.linkSync(b.file, a.file);
	blocked();
	assert.equal(fs.statSync(a.file).nlink, 2);
	fs.unlinkSync(a.file);
	fs.writeFileSync(a.file, saved, { mode: 0o644 });
	fs.chmodSync(a.file, 0o644);
	blocked();
	assert.deepEqual(fs.readFileSync(a.file), saved);
});

it("rejects a file that grows during the read, even if it is still valid JSON", t => {
	const { history, file } = fixture(t);
	history.remember([item]);
	const inode = fs.statSync(file).ino;
	const stat = fs.fstatSync;
	t.mock.method(fs, "fstatSync", (fd: number) => {
		const result = stat(fd);
		if (result.ino === inode) fs.appendFileSync(file, " ");
		return result;
	});
	assert.throws(() => history.previous(hash), /Invalid review history/);
	assert.throws(() => history.remember([{ hash, prompt: "edited" }]), /Invalid review history/);
	assert.equal(fs.statSync(file).ino, inode);
});

it("retains the previous complete history if atomic replacement fails", t => {
	const { history, file, directory } = fixture(t);
	history.remember([item]);
	const saved = fs.readFileSync(file);
	t.mock.method(fs, "renameSync", () => { throw new Error("rename failed"); });
	assert.throws(() => history.remember([{ hash, prompt: "edited" }]), /rename failed/);
	assert.deepEqual(fs.readFileSync(file), saved);
	assert.deepEqual(fs.readdirSync(directory), ["review-variant-history.json"]);
});
