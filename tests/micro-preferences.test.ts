import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { createMicroPreferences } from "../src/server/study/micro-preferences.ts";
import { createStudyHttpResponse } from "../src/server/study/http.ts";
import type { StudyRuntime } from "../src/server/study/runtime.ts";

function fixture(directory: string) {
	const microPreferences = createMicroPreferences(directory);
	const changes: string[] = [];
	const serve = createStudyHttpResponse({
		getRuntime: () => ({ microPreferences, changed(_id: unknown, area: string) { changes.push(area); } } as unknown as StudyRuntime),
	});
	const request = (body?: unknown, origin = "http://localhost") => serve(new Request("http://localhost/api/study/micro-preferences", {
		method: body ? "PUT" : "GET",
		headers: { origin, "content-type": "application/json", "x-learnharness-study": "1" },
		body: JSON.stringify(body),
	}));
	return { request, microPreferences, changes };
}

it("keeps automatic cards opt-in per profile, rejects stale consent and cancels work after durable revocation", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-micro-opt-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const a = fixture(path.join(dir, "a")), b = fixture(path.join(dir, "b"));
	assert.deepEqual(await (await a.request()).json(), { revision: 1, enabled: false });
	assert.deepEqual(fs.readdirSync(dir), []);
	const optIn = { expectedRevision: 1, enabled: true };
	assert.equal((await a.request(optIn, "https://foreign.invalid")).status, 403);
	assert.equal((await a.request({ ...optIn, profile: "b" })).status, 400);
	assert.equal((await a.request({ ...optIn, enabled: "true" })).status, 400);
	assert.deepEqual(await (await a.request(optIn)).json(), { revision: 2, enabled: true });
	assert.equal(fixture(path.join(dir, "a")).microPreferences.enabled(), true);
	assert.equal(b.microPreferences.enabled(), false);
	const cancels: boolean[] = [];
	const off = a.microPreferences.onDisabled(() => cancels.push(a.microPreferences.enabled()));
	assert.equal((await a.request({ expectedRevision: 1, enabled: false })).status, 409);
	assert.deepEqual(cancels, []);
	assert.equal((await a.request({ expectedRevision: 2, enabled: false })).status, 200);
	off();
	assert.deepEqual(cancels, [false]);
	assert.equal((await a.request({ expectedRevision: 2, enabled: true })).status, 409);
	assert.equal(a.microPreferences.enabled(), false);
	assert.deepEqual(a.changes, ["preferences", "preferences"]);
	assert.deepEqual(b.changes, []);
});

it("fails closed on damaged, foreign or overexposed consent records without overwriting them", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-micro-opt-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const f = fixture(dir);
	const file = path.join(dir, "micro-preferences.json");
	assert.equal((await f.request({ expectedRevision: 1, enabled: true })).status, 200);
	assert.equal(fs.statSync(file).mode & 0o777, 0o600);
	fs.chmodSync(file, 0o644);
	assert.equal(f.microPreferences.enabled(), false);
	fs.chmodSync(file, 0o600);
	fs.renameSync(file, file + ".other");
	fs.symlinkSync(file + ".other", file);
	assert.equal(f.microPreferences.enabled(), false);
	fs.unlinkSync(file);
	fs.writeFileSync(file, "broken", { mode: 0o600 });
	assert.equal(f.microPreferences.enabled(), false);
	assert.equal((await f.request()).status, 503);
	assert.equal((await f.request({ expectedRevision: 1, enabled: true })).status, 503);
	assert.equal(fs.readFileSync(file, "utf8"), "broken");
});
