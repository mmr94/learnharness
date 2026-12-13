import type { ReviewDiagram } from "../core/study-review.ts";
import { circuitKinds, reviewCircuit } from "./review-circuit.ts";
export { circuitInstructions, circuitKinds } from "./review-circuit.ts";

// Rounded-up width classes for ReviewFigure's 13px medium system-ui, checked
// in WebKit and Chromium. Each layout also reserves a gutter for font variation.
function width(text: string): number {
	let pixels = 0;
	for (const glyph of text) {
		const base = glyph.normalize("NFD")[0]!;
		if (" il.,'".includes(base)) pixels += 5;
		else if ("!()-/:;I[]frt".includes(base)) pixels += 7;
		else if ("mMW%@".includes(base)) pixels += 14;
		else if (/[A-Zw]/.test(base)) pixels += 11;
		else if (/[a-z0-9]/.test(base)) pixels += 9;
		else pixels += 16;
	}
	return pixels;
}

// Wrap at word boundaries only. Never truncate a unit, identifier or formula.
function wrap(label: string, limit: number, maxLines: number): string[] | undefined {
	const lines: string[] = [];
	let line = "";
	for (const word of label.split(" ")) {
		if (width(word) > limit) return;
		const next = line ? `${line} ${word}` : word;
		if (width(next) <= limit) line = next;
		else {
			lines.push(line);
			line = word;
		}
	}
	lines.push(line);
	return lines.length <= maxLines ? lines : undefined;
}

function center(figure: ReviewDiagram, text: string[], x: number, y: number) {
	const top = y - (text.length - 1) * 9;
	text.forEach((line, i) => figure.labels.push([x, top + i * 18, line]));
}

function comparison(labels: string[]): ReviewDiagram | undefined {
	const figure: ReviewDiagram = { alt: "", height: 4, labels: [], lines: [] };
	const pairs: string[] = [];
	for (let i = 0; i < labels.length; i += 2) {
		const key = labels[i]!, value = labels[i + 1]!;
		const left = wrap(key, 132, 3), right = wrap(value, 132, 3);
		if (!left || !right || key === value) return;
		pairs.push(`${key} — ${value}`);
		const row = 40 + (Math.max(left.length, right.length) - 1) * 18;
		const y = figure.height + row / 2;
		if (i > 0) figure.lines.push([8, figure.height, 312, figure.height]);
		center(figure, left, 84, y);
		center(figure, right, 236, y);
		figure.height += row;
	}
	figure.lines.push([160, 4, 160, figure.height]);
	figure.height += 4;
	figure.alt = pairs.join(". ");
	return figure;
}

function sequence(kind: "flow" | "timeline", labels: string[]): ReviewDiagram | undefined {
	const flow = kind === "flow";
	const figure: ReviewDiagram = { alt: labels.join(" → "), height: 0, labels: [], lines: [] };
	const rows: string[][] = [];
	for (const label of labels) {
		const row = wrap(label, flow ? 276 : 244, 2);
		if (!row) return;
		rows.push(row);
	}
	const half = Math.max(64, 12 + Math.ceil(Math.max(...rows.flat().map(width)) / 2));
	let previousMilestone = 0;
	for (const row of rows) {
		const gap = figure.height ? 20 : 4;
		const top = figure.height + (flow ? gap : 0);
		const bottom = top + (flow ? 30 : 40) + (row.length - 1) * 18;
		const y = (top + bottom) / 2;
		center(figure, row, flow ? 160 : 178, y);
		if (flow) {
			const l = 160 - half, r = 160 + half;
			figure.lines.push([l, top, r, top], [r, top, r, bottom], [r, bottom, l, bottom], [l, bottom, l, top]);
			if (figure.height) figure.lines.push([160, figure.height, 160, top - 4],
				[155, top - 9, 160, top - 4], [165, top - 9, 160, top - 4]);
		} else {
			// A continuous time axis with hollow milestones, one per event.
			if (previousMilestone) figure.lines.push([22, previousMilestone + 6, 22, y - 6]);
			figure.lines.push([16, y, 22, y - 6], [22, y - 6, 28, y],
				[28, y, 22, y + 6], [22, y + 6, 16, y], [28, y, 44, y]);
			previousMilestone = y;
		}
		figure.height = bottom;
	}
	if (flow) figure.height += 4;
	return figure;
}

/** Only the host chooses geometry and alternative text. An unusable optional
 * diagram is omitted in its entirety, leaving a self-contained question. */
export function reviewDiagram(input: unknown): ReviewDiagram | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input)
		|| Object.keys(input).some(key => key !== "kind" && key !== "labels")
		|| !Object.hasOwn(input, "kind") || !Object.hasOwn(input, "labels")) return;
	const { kind, labels } = input as Record<string, unknown>;
	if (!Array.isArray(labels) || (kind === "comparison" ? ![4, 6].includes(labels.length)
		: labels.length < 2 || labels.length > 4)) return;
	const clean: string[] = [];
	for (const label of labels) {
		if (typeof label !== "string" || label.length > 28 || !/[\p{L}\p{N}]/u.test(label)
			|| /[\p{C}\p{Zl}\p{Zp}]|<[^>]*>/u.test(label)) return;
		clean.push(label.trim().normalize("NFC").replace(/ +/g, " "));
	}
	if (kind !== "flow" && kind !== "timeline" && kind !== "comparison") {
		const circuit = circuitKinds.find(item => item === kind);
		return circuit && reviewCircuit(circuit, clean);
	}
	const keys = kind === "comparison" ? clean.filter((_, i) => i % 2 === 0) : clean;
	if (new Set(keys).size !== keys.length) return;
	return kind === "comparison" ? comparison(clean) : sequence(kind, clean);
}
