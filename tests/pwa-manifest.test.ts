import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import manifest from "../app/manifest.ts";

test("install metadata identifies one private app without embedding profile data or external URLs", () => {
	const value = manifest();
	assert.equal(value.id, "/");
	assert.equal(value.start_url, "/");
	assert.equal(value.scope, "/");
	assert.equal(value.display, "standalone");
	assert.ok(value.name);
	assert.ok(value.short_name);
	assert.equal(value.prefer_related_applications, undefined);
	assert.equal(value.related_applications, undefined);
	assert.doesNotMatch(JSON.stringify(value), /https?:|auth|token|chat_|session|api\//i);
});

test("installation icons are real square PNGs at the declared Android and Apple dimensions", () => {
	const root = path.resolve(import.meta.dirname, "../public");
	const icons = [...manifest().icons!, { src: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }];
	for (const icon of icons) {
		assert.match(icon.src, /^\/icons\/[a-z0-9-]+\.png$/);
		const bytes = fs.readFileSync(path.join(root, icon.src));
		assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
		const [width, height] = icon.sizes!.split("x").map(Number);
		assert.equal(bytes.readUInt32BE(16), width, icon.src);
		assert.equal(bytes.readUInt32BE(20), height, icon.src);
		assert.equal(icon.type, "image/png");
	}
});
