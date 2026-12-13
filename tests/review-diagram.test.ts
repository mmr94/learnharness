import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewDiagram } from "../src/agent/review-diagram.ts";
import { isStoredReviewQuiz } from "../src/core/study-review.ts";

function render(kind: string, labels: string[]) {
	const diagram = reviewDiagram({ kind, labels });
	assert.ok(diagram);
	assert.ok(isStoredReviewQuiz({
		prompt: "Question", choices: ["A", "B"], correctIndex: 0,
		hint: "Hint", explanation: "Explanation", diagram,
	}));
	assert.ok(diagram.lines.length > 0);
	assert.equal(diagram.labels.map(([, , text]) => text).join(" "), labels.join(" "));
	return diagram;
}

test("flow preserves the sequence even when every box wraps at the viewport height limit", () => {
	const labels = [1, 2, 3, 4].map(n => `${"W".repeat(12)} ${"M".repeat(12)} ${n}`);
	const diagram = render("flow", labels);
	assert.equal(diagram.alt, labels.join(" → "));
	assert.equal(diagram.height, 260);
	assert.equal(diagram.labels.length, 8);
	for (const [x, y] of diagram.labels) {
		assert.equal(x, 160);
		assert.ok(y >= 12 && y <= diagram.height - 12);
		for (const [x1, y1, x2, y2] of diagram.lines) {
			if (x1 <= x && x2 >= x) assert.ok(y1 > y + 10 || y2 < y - 10);
		}
	}
});

test("timeline connects milestones in order and keeps the text clear of the axis", () => {
	const labels = ["1789", "1792", "1799"];
	const timeline = render("timeline", labels);
	assert.equal(timeline.alt, labels.join(" → "));
	assert.notDeepEqual(timeline.lines, render("flow", labels).lines);
	assert.ok(timeline.lines.every(([x1, , x2]) => x1 < 50 && x2 < 50));
	assert.equal(timeline.lines.filter(([x1, , x2]) => x1 === x2).length, 2);
	assert.equal(render("timeline", ["Start", "End"]).height, 80);
});

test("comparison wraps each cell independently and reads complete pairs in order", () => {
	const labels = ["RAM", "Mémoire vive temporaire", "ROM", "Mémoire morte", "Flash", "Persistante"];
	const diagram = render("comparison", labels);
	assert.equal(diagram.alt, "RAM — Mémoire vive temporaire. ROM — Mémoire morte. Flash — Persistante");
	const [key, top, bottom] = diagram.labels;
	assert.ok(key && top && bottom);
	assert.ok(key[0] < 160 && top[0] > 160 && top[0] === bottom[0]);
	assert.equal(key[1], (top[1] + bottom[1]) / 2);
	assert.ok(bottom[1] - top[1] >= 18);
	render("comparison", ["Voltage", "3.3 V", "Threshold", "3.3 V"]);
});

test("width checks distinguish narrow letters, wide letters and unbreakable CJK labels", () => {
	render("flow", ["i".repeat(28), "x < 12"]);
	for (const label of ["W".repeat(28), "w".repeat(28), "界".repeat(28)]) {
		assert.equal(reviewDiagram({ kind: "flow", labels: [label, "B"] }), undefined);
	}
	assert.equal(reviewDiagram({ kind: "comparison", labels: ["A", "W".repeat(12), "B", "V"] }), undefined);
});

test("invalid or ambiguous content cannot introduce markup, geometry or a misleading alternative", () => {
	const flow = { kind: "flow", labels: ["A", "B"] };
	for (const value of [
		undefined, null, [], {}, "text", { ...flow, kind: "svg" }, { ...flow, alt: "Answer" },
		{ ...flow, lines: [] }, { ...flow, labels: "AB" }, { ...flow, labels: ["A"] },
		{ ...flow, labels: ["A", "B", "C", "D", "E"] }, { ...flow, labels: ["é", " e\u0301 "] },
		...["", " ", "…", null, 2, {}, "i".repeat(29), "a\nb", "a\u202Eb", "<b>A</b>"]
			.map(value => ({ ...flow, labels: ["B", value] })),
		...[["A", "B"], ["A", "B", "C", "D", "E"], ["A", "1", "A", "2"], ["A", "A", "B", "2"]]
			.map(labels => ({ kind: "comparison", labels })),
	]) assert.equal(reviewDiagram(value), undefined);
});
