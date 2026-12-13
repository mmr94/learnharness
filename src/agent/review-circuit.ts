import type { ReviewDiagram } from "../core/study-review.ts";

export const circuitKinds = ["pull-up", "pull-down", "divider", "wire"] as const;
type CircuitKind = typeof circuitKinds[number];

export const circuitInstructions = `For a circuit problem use a matching electrical diagram when the connections aid reasoning. Use only these exact kind and labels layouts:
- pull-up or pull-down ["fr","3.3 V","10 kΩ","open"]. Ideal GPIO input, negligible current. Resistor to supply (pull-up) or ground (pull-down), switch to opposite rail. State "open" or "closed".
- divider ["en","5 V","10 kΩ","2 kΩ"]. R1 from supply to A, R2 from A to ground. Output A is unloaded.
- wire ["fr","1.5 V"]. Node A held at the specified potential, ideal wire to B, ideal voltmeter from B to ground.
First label is the card language "fr" or "en". Include V and Ω, kΩ or MΩ. Use positive values with at most four integer and three fractional digits. Only wire allows zero or negative voltage. Match all values, names, references and switch states to the question. Never label the unknown with its answer.`;

function ring(figure: ReviewDiagram, x: number, y: number, radius: number) {
	const steps = radius > 5 ? 20 : 8;
	const point = (index: number) => {
		const angle = 2 * Math.PI * index / steps;
		return [x + Math.round(radius * Math.cos(angle)), y + Math.round(radius * Math.sin(angle))] as const;
	};
	for (let i = 0; i < steps; i++) figure.lines.push([...point(i), ...point(i + 1)]);
}

function ground(figure: ReviewDiagram, x: number, y: number) {
	for (const width of [14, 9, 4]) {
		figure.lines.push([x - width, y, x + width, y]);
		y += 5;
	}
	figure.labels.push([x + 42, y - 10, "GND"]);
}

function wire(fr: boolean, voltage: string): ReviewDiagram {
	const figure: ReviewDiagram = {
		height: 158,
		alt: fr
			? `A est à ${voltage} par rapport à la masse. Fil idéal de A à B. Voltmètre idéal entre B (+) et la masse (−).`
			: `A is at ${voltage} relative to ground. Ideal wire from A to B. Ideal voltmeter from B (+) to ground (−).`,
		lines: [[58, 35, 92, 35], [75, 35, 75, 55], [75, 55, 215, 55], [215, 55, 215, 78], [215, 114, 215, 134]],
		labels: [[75, 16, voltage], [75, 72, "A"], [215, 38, "B"], [215, 96, "V"], [185, 78, "+"], [185, 114, "−"]],
	};
	ring(figure, 215, 96, 18);
	ground(figure, 215, 134);
	return figure;
}

// Two series elements join the rails at a single tap. Each occupies one
// 76-unit slot. The open contact has a real gap, even in the small preview.
function tappedCircuit(voltage: string, tap: string): ReviewDiagram {
	const figure: ReviewDiagram = {
		alt: "", height: 212,
		lines: [[121, 36, 155, 36], [138, 112, 218, 112]],
		labels: [[138, 16, voltage], [252, 112, tap]],
	};
	// A solid junction distinguishes the tap from the hollow test terminal.
	for (let dy = -3; dy <= 3; dy++) {
		const half = Math.round(Math.sqrt(9 - dy * dy));
		figure.lines.push([138 - half, 112 + dy, 138 + half, 112 + dy]);
	}
	ring(figure, 222, 112, 4);
	ground(figure, 138, 188);
	return figure;
}

function resistor(figure: ReviewDiagram, y: number, name: string, value: string) {
	figure.lines.push([138, y - 38, 138, y - 20], [138, y + 20, 138, y + 38],
		[130, y - 20, 146, y - 20], [130, y + 20, 146, y + 20],
		[130, y - 20, 130, y + 20], [146, y - 20, 146, y + 20]);
	figure.labels.push([65, y - 10, name], [65, y + 10, value]);
}

function button(figure: ReviewDiagram, y: number, state: string, closed: boolean) {
	figure.lines.push([138, y - 38, 138, y - 21], [138, y + 21, 138, y + 38],
		[138, y + 13, closed ? 138 : 119, closed ? y - 13 : y - 10]);
	ring(figure, 138, y - 17, 4);
	ring(figure, 138, y + 17, 4);
	figure.labels.push([65, y, state]);
}

// Accept quantities only. No free labels, markup, coordinates or solution
// annotations can enter the figure or its accessible description.
export function reviewCircuit(kind: CircuitKind, labels: string[]): ReviewDiagram | undefined {
	if (labels.length !== (kind === "wire" ? 2 : 4)) return;
	const [locale, supply, first, last] = labels;
	if (locale !== "fr" && locale !== "en") return;
	const fr = locale === "fr";
	function quantity(label: string | undefined, voltage: boolean) {
		const match = /^([+−-]?(?:0|[1-9]\d{0,3})(?:[.,]\d{1,3})?)\s?(V|[kM]?Ω)$/u.exec(label ?? "");
		if (!match || (match[2] === "V") !== voltage) return;
		const number = match[1]!.replace("−", "-").replace(",", ".");
		if (Number(number) <= 0 && kind !== "wire") return;
		return `${number.replace("-", "−").replace(".", fr ? "," : ".")} ${match[2]}`;
	}
	const voltage = quantity(supply, true);
	if (!voltage) return;
	if (kind === "wire") return wire(fr, voltage);
	const r1 = quantity(first, false);
	if (!r1) return;
	if (kind === "divider") {
		const r2 = quantity(last, false);
		if (!r2) return;
		const figure = tappedCircuit(voltage, "A");
		resistor(figure, 74, "R1", r1);
		resistor(figure, 150, "R2", r2);
		figure.alt = fr
			? `R1 (${r1}) entre l’alimentation ${voltage} et A. R2 (${r2}) entre A et la masse. Sortie A à vide.`
			: `R1 (${r1}) from the ${voltage} supply to A. R2 (${r2}) from A to ground. Output A is unloaded.`;
		return figure;
	}
	if (last !== "open" && last !== "closed") return;
	const up = kind === "pull-up", closed = last === "closed";
	const state = fr ? (closed ? "fermé" : "ouvert") : last;
	const figure = tappedCircuit(voltage, "GPIO");
	resistor(figure, up ? 74 : 150, "R", r1);
	button(figure, up ? 150 : 74, state, closed);
	const rail = fr ? `l’alimentation ${voltage}` : `the ${voltage} supply`;
	const gnd = fr ? "la masse" : "ground";
	const rTarget = up ? rail : gnd, switchTarget = up ? gnd : rail;
	figure.alt = fr
		? `Entrée GPIO de courant négligeable. Résistance de ${r1} entre GPIO et ${rTarget}. Bouton ${state} entre GPIO et ${switchTarget}.`
		: `GPIO input draws negligible current. ${r1} resistor from GPIO to ${rTarget}. Switch ${state} between GPIO and ${switchTarget}.`;
	return figure;
}
