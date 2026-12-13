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

function circuit(kind: string, labels: string[]) {
	const figure = reviewDiagram({ kind, labels });
	assert.ok(figure);
	assert.ok(isStoredReviewQuiz({
		prompt: "Question", choices: ["A", "B"], correctIndex: 0,
		hint: "Hint", explanation: "Explanation", diagram: figure,
	}));
	for (const [x, y, label] of figure.labels) {
		// 10 units per glyph exceeds the mean width of each quantity at 13px.
		const half = 5 * label.length;
		assert.ok(x > half && 320 - x > half && y > 9 && figure.height - y > 9);
		for (const [x1, y1, x2, y2] of figure.lines) {
			assert.ok(Math.max(x1, x2) < x - half || Math.min(x1, x2) > x + half ||
				Math.max(y1, y2) < y - 9 || Math.min(y1, y2) > y + 9, `overlap near ${label}`);
		}
	}
	return figure;
}

test("GPIO resistor and push button swap rails together, contacts close only on request", () => {
	for (const kind of ["pull-up", "pull-down"]) {
		const up = kind === "pull-up";
		const y = up ? 150 : 74;
		const open = circuit(kind, ["fr", "3.3 V", "10 kΩ", "open"]);
		const closed = circuit(kind, ["en", "3,3V", "10kΩ", "closed"]);
		assert.ok(open.alt.includes(up ? "GPIO et l’alimentation 3,3 V. Bouton ouvert entre GPIO et la masse"
			: "GPIO et la masse. Bouton ouvert entre GPIO et l’alimentation 3,3 V"));
		assert.ok(closed.alt.includes(up ? "GPIO to the 3.3 V supply. Switch closed between GPIO and ground"
			: "GPIO to ground. Switch closed between GPIO and the 3.3 V supply"));
		assert.ok(open.labels.some(([, cy, label]) => label === "10 kΩ" && (cy < 112) === up));
		assert.ok(open.lines.some(([x1, y1, x2, y2]) => x1 === 138 && y1 === y + 13 && x2 === 119 && y2 === y - 10));
		const bridge = ([x1, y1, x2, y2]: number[]) => x1 === 138 && y1 === y + 13 && x2 === 138 && y2 === y - 13;
		assert.equal(open.lines.some(bridge), false);
		assert.ok(closed.lines.some(bridge));
	}
});

test("unloaded divider keeps R1 above A, R2 below, and allows equal values", () => {
	const divider = circuit("divider", ["fr", "6.6 V", "10 kΩ", "10 kΩ"]);
	assert.equal(divider.labels.filter(([, , label]) => label === "10 kΩ").length, 2);
	assert.ok(divider.alt.includes("Sortie A à vide"));
	assert.ok(!divider.alt.includes("3,3"));
	const unequal = circuit("divider", ["en", "12 V", "2 kΩ", "470 Ω"]);
	assert.ok(unequal.labels.some(([, y, text]) => y < 112 && text === "2 kΩ"));
	assert.ok(unequal.labels.some(([, y, text]) => y > 112 && text === "470 Ω"));
	assert.equal(unequal.alt, "R1 (2 kΩ) from the 12 V supply to A. R2 (470 Ω) from A to ground. Output A is unloaded.");
	circuit("divider", ["en", "+9999.999 V", "+9999.999 MΩ", "0.001 Ω"]);
});

test("ideal wire connects A and B with voltmeter polarity referenced to ground", () => {
	const figure = circuit("wire", ["fr", "-1.2 V"]);
	assert.ok(figure.alt.includes("A est à −1,2 V"));
	assert.ok(figure.alt.includes("B (+) et la masse (−)"));
	assert.ok(figure.lines.some(([x1, y1, x2, y2]) => x1 === 75 && y1 === 55 && x2 === 215 && y2 === 55));
	assert.ok(circuit("wire", ["en", "0V"]).alt.includes("0 V relative to ground"));
});

test("circuit renderer rejects ambiguous units, open-ended labels and invalid contacts", () => {
	for (const [kind, labels] of [
		["wire", ["en", "1.2 V", "0 V"]], ["wire", ["de", "1V"]],
		["pull-up", ["fr", "3.3 V", "10 kΩ", "on"]], ["pull-down", ["en", "3 V", "closed"]],
		["divider", ["fr", "0 V", "1 Ω", "1 Ω"]], ["divider", ["fr", "-5 V", "1 Ω", "1 Ω"]],
	]) assert.equal(reviewDiagram({ kind, labels }), undefined);
	for (const value of ["0 Ω", "-1 kΩ", "100 k", "3 V", "1 mΩ", "2 kΩ 10 Ω", "1e2 Ω", "1 Ω<svg>", "10 Ω\u202e"]) {
		assert.equal(reviewDiagram({ kind: "pull-up", labels: ["fr", "3.3 V", value, "open"] }), undefined);
	}
	for (const value of ["-V", "5000 mV", "3.1,2 V", "3.3 V\n", "5 V (HIGH)", "NaN", "1e5 V", "5 Ω", "12345 V"]) {
		assert.equal(reviewDiagram({ kind: "wire", labels: ["fr", value] }), undefined);
	}
});
