import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { LocaleProvider } from "../components/i18n.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ReviewFigure } from "../components/review/review-figure.tsx";
import type { ReviewDiagram } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

const diagram: ReviewDiagram = {
	alt: "Close", height: 112, lines: [[12, 8, 24, 72]],
	labels: [[36, 82, "<script>alert(1)</script>"], [86, 93, "Zoom in"]],
};

test("review renders plain SVG text and keeps learning content literal in French", () => {
	const markup = renderToStaticMarkup(<LocaleProvider initialLocale="fr"><ReviewFigure diagram={diagram} /></LocaleProvider>);
	const { document } = parseHTML(markup);
	const opener = document.querySelector('[data-testid="review-figure"]')!;
	const svg = opener.querySelector('svg[role="img"]')!;
	assert.equal(opener.getAttribute("aria-label"), "Agrandir le diagramme");
	assert.equal(opener.getAttribute("aria-describedby"), svg.id);
	assert.equal(svg.getAttribute("aria-label"), diagram.alt);
	assert.equal(svg.getAttribute("viewBox"), "0 0 320 112");
	assert.equal(svg.querySelector("line")?.getAttribute("y2"), "72");
	assert.equal(svg.querySelector("script"), null);
	assert.deepEqual([...svg.querySelectorAll("text")].map(node => node.textContent), diagram.labels.map(label => label[2]));
});

test("the review figure dialog focuses Close, supports zoom and returns focus to the opener", async () => {
	const dom = parseHTML("<html><body><main></main></body></html>");
	const globals = {
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restore = installModalDom(dom);
	const root = createRoot(document.querySelector("main")!);
	const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
	try {
		await act(async () => root.render(<InteractionLayersProvider><ReviewFigure diagram={diagram} /></InteractionLayersProvider>));
		const opener = button("Expand diagram");
		await act(async () => opener.click());
		const dialog = document.querySelector('[role="dialog"]')!;
		assert.equal(dialog.getAttribute("aria-modal"), "true");
		assert.equal(document.activeElement, button("Close"));
		const viewport = dialog.querySelector('svg[role="img"]')!.parentElement!;
		await act(async () => button("Zoom in").click());
		assert.ok(viewport.classList.contains("w-[200%]"));
		await act(async () => button("Zoom out").click());
		assert.ok(viewport.classList.contains("w-full"));
		await act(async () => button("Close").click());
		await delay(5);
		assert.equal(document.querySelector('[role="dialog"]'), null);
		assert.equal(document.activeElement, opener);
	} finally {
		await act(async () => root.unmount());
		await delay(5);
		restore();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
