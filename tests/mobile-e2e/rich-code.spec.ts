import type { Locator, Page, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures";
import { translateUi } from "./i18n";

// Literal gold values for the synthetic fixture. Importing seed.ts here would
// load the server graph inside Playwright's browser-test discovery process.
const codeSource = String.raw`// Ligne longue volontaire : le code doit défiler dans son bloc, sans élargir toute l’application.
const char* diagnostic = "capteur_temperature_adresse_0x48_reference_de_tension_3_3V_calibration_mesure_corrigee_et_commentaire_detaille";
for (int sample = 0; sample < 8; ++sample) {
  const float voltage = readSensor() * 3.3f / 4095.0f;
  logMeasurement(sample, voltage);
}
`;
const equationSource = String.raw`U_{\mathrm{sortie}} = U_{\mathrm{entrée}} \frac{R_2}{R_1 + R_2}.`;

async function capture(page: Page, testInfo: TestInfo, name: string, data: unknown) {
	await testInfo.attach(`${name}-geometry`, { body: JSON.stringify(data, null, 2), contentType: "application/json" });
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(name, { path, contentType: "image/png" });
}

async function noPageOverflow(page: Page) {
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

async function scrollIntoReadingArea(page: Page, target: Locator) {
	// The sibling question dock is outside native scrollIntoView's clipping
	// model. Position the test target inside the actual reading lane, without
	// presenting this vertical fixture positioning as a native scroll gesture.
	await expect.poll(() => page.locator("[data-dock-viewport]").evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(0);
	await target.evaluate(element => {
		const scroller = element.closest('[role="log"]')?.firstElementChild as HTMLElement | null;
		const dock = document.querySelector("[data-dock-viewport]");
		if (!scroller || !dock) throw new Error("The technical lesson needs its reading viewport and dock");
		const viewport = scroller.getBoundingClientRect();
		const bottom = Math.min(viewport.bottom, dock.getBoundingClientRect().top);
		const box = element.getBoundingClientRect();
		scroller.scrollTop += box.top + box.height / 2 - (viewport.top + bottom) / 2;
	});
}

async function copyGeometry(button: Locator) {
	await button.scrollIntoViewIfNeeded();
	return button.evaluate(element => {
		const box = element.getBoundingClientRect();
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		return { width: box.width, height: box.height, opacity: Number(getComputedStyle(element).opacity),
			inside: box.left >= -0.5 && box.right <= innerWidth + 0.5 && box.top >= -0.5 && box.bottom <= innerHeight + 0.5,
			hit: hit !== null && (hit === element || element.contains(hit)) };
	});
}

async function copyClearance(wrapper: Locator, kind: "code" | "table") {
	return wrapper.evaluate((wrapper, kind) => {
		const copy = wrapper.querySelector<HTMLElement>('[data-testid="md-copy"]')!;
		const scroller = [...wrapper.querySelectorAll<HTMLElement>("*")].find(element => element.scrollWidth > element.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(element).overflowX));
		const initial = scroller?.scrollLeft ?? 0;
		const maximum = scroller ? scroller.scrollWidth - scroller.clientWidth : 0;
		try {
			return [...new Set([0, maximum / 2, maximum])].map(offset => {
				if (scroller) scroller.scrollLeft = offset;
				const copyBottom = copy.getBoundingClientRect().bottom;
				let contentTop: number;
				if (kind === "table") contentTop = wrapper.querySelector("table")!.getBoundingClientRect().top;
				else {
					const texts = document.createTreeWalker(wrapper.querySelector("pre")!, NodeFilter.SHOW_TEXT);
					let text: Node | null;
					while ((text = texts.nextNode()) && !text.textContent?.trim()) { /* Skip empty formatting nodes. */ }
					if (!text) throw new Error("The code fixture must keep its first line");
					const range = document.createRange(); range.selectNodeContents(text);
					contentTop = range.getBoundingClientRect().top;
				}
				return { scrollLeft: scroller?.scrollLeft ?? 0, copyBottom, contentTop, gap: contentTop - copyBottom };
			});
		} finally { if (scroller) scroller.scrollLeft = initial; }
	}, kind);
}

for (const locale of ["fr", "en"] as const) {
	for (const theme of ["default", "ivory"] as const) {
		test(`technical lesson keeps content and internal scrollers · ${locale} · ${theme}`, async ({ browserName, context, page, qa }, testInfo) => {
			const tr = (text: string) => translateUi(text, locale);
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
			await qa.request("/api/settings/appearance", { method: "PUT", body: { theme } });
			// This verifies the app's copy payload and feedback without requiring
			// browser-specific clipboard permissions. OS clipboard delivery is a
			// separate real-device check, not inferred from this test boundary.
			await page.addInitScript(() => {
				Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
					writeText: async (text: string) => { (window as Window & { mobileQaCopied?: string }).mobileQaCopied = text; },
				} });
				window.addEventListener("keydown", event => {
					if (event.key === "ArrowRight" && event.target instanceof HTMLElement && event.target.classList.contains("rich-code-blocks--rendered")) {
						(window as Window & { mobileQaArrowOffset?: number }).mobileQaArrowOffset = event.target.scrollLeft;
					}
				}, true);
			});
			await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
			await expect(page.locator("html")).toHaveClass(theme === "ivory" ? /light/ : /dark/);
			const rendered = page.locator('.rich-code-blocks--rendered[data-language="tikz"]');
			await expect(rendered.locator(":scope > svg")).toHaveCount(3, { timeout: 20_000 });
			await noPageOverflow(page);
			const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
			expect(viewport).not.toMatch(/user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:\s*[,;]|\s*$)/i);

			const diagrams = [];
			for (let index = 0; index < 3; index++) {
				const diagram = rendered.nth(index);
				await diagram.scrollIntoViewIfNeeded();
				await expect(diagram).toBeVisible();
				await expect(diagram.locator(":scope > svg")).toHaveAttribute("role", "img");
				const geometry = await diagram.evaluate(root => {
					const svg = root.querySelector("svg")!;
					const bounds = root.getBoundingClientRect();
					const reference = document.querySelector(".katex")!;
					return { clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, width: svg.getBoundingClientRect().width,
						left: bounds.left, right: bounds.right, viewportWidth: innerWidth, mathFontPx: parseFloat(getComputedStyle(reference).fontSize),
						text: svg.textContent,
						labels: [...svg.querySelectorAll("text")].map(label => { const matrix = label.getScreenCTM()!; return {
							texSize: parseFloat(label.getAttribute("font-size")!), fontPx: parseFloat(getComputedStyle(label).fontSize) * Math.hypot(matrix.a, matrix.b),
						}; }),
					};
				});
				expect(geometry.left).toBeGreaterThanOrEqual(-0.5);
				expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth + 0.5);
				expect(geometry.labels.length).toBeGreaterThan(0);
				for (const label of geometry.labels) expect(Math.abs(label.fontPx - geometry.mathFontPx * label.texSize / 10)).toBeLessThan(0.1);
				if (index === 0) {
					// TeX's bundled font encodes the accent as a separate glyph;
					// SVG textContent is not a Unicode transcription of the source.
					// The attached image covers the accented label's actual display.
					expect(geometry.text).toContain("Traitement");
					expect(geometry.text).toContain("Sortie");
					expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
					await scrollIntoReadingArea(page, diagram);
					await expect(diagram).toHaveAttribute("tabindex", "0");
					// The host reserves Tab for its field cycle. Check the actual
					// focused scroller rather than claiming native host Tab order.
					await diagram.focus(); await expect(diagram).toBeFocused();
					await diagram.evaluate(root => {
						root.scrollLeft = 0;
						delete (window as Window & { mobileQaArrowOffset?: number }).mobileQaArrowOffset;
					});
					await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
					await diagram.press("ArrowRight");
					if (browserName === "chromium") {
						await expect.poll(() => diagram.evaluate(root => root.scrollLeft)).toBeGreaterThan(0);
						// Focus itself must not account for the positive offset.
						expect(await page.evaluate(() => (window as Window & { mobileQaArrowOffset?: number }).mobileQaArrowOffset)).toBe(0);
					}
					// WebKit's native ArrowRight observation is recorded, not used as
					// a responsive acceptance gate: the matched HTML control is also
					// observed separately. Native iOS swipe delivery is an Appium check.
					const keyboard = await diagram.evaluate(root => ({ focused: document.activeElement === root, focusVisible: root.matches(":focus-visible"),
						boxShadow: getComputedStyle(root).boxShadow, beforeDefault: (window as Window & { mobileQaArrowOffset?: number }).mobileQaArrowOffset, observedOffset: root.scrollLeft }));
					expect(keyboard.focused).toBe(true); expect(keyboard.focusVisible).toBe(true);
					expect(keyboard.boxShadow).toContain("3px");
					await diagram.evaluate(root => { root.scrollLeft = 0; });
					await capture(page, testInfo, "wide-diagram-start", { ...geometry, keyboard: { ...keyboard, nativeHorizontalScrollVerified: browserName === "chromium" } });
					// Cross-browser geometry boundary. Native swipe delivery is covered
					// independently by the plugin Chrome harness and Appium runs.
					await diagram.evaluate(root => { root.scrollLeft = root.scrollWidth; });
					await expect.poll(() => diagram.evaluate(root => root.scrollLeft)).toBeGreaterThan(0);
					const lastLabelVisible = await diagram.evaluate(root => {
						const label = [...root.querySelectorAll("svg text")].find(label => label.textContent === "Sortie")!;
						const box = label.getBoundingClientRect(), boundary = root.getBoundingClientRect();
						return box.left >= boundary.left && box.right <= boundary.right;
					});
					expect(lastLabelVisible).toBe(true);
					await capture(page, testInfo, "wide-diagram-end", geometry);
				}
				diagrams.push(geometry);
				await noPageOverflow(page);
			}

			const code = page.getByTestId("md-code").filter({ hasText: "const char* diagnostic" }).first();
			const codeCopy = code.getByRole("button", { name: tr("Copy code"), exact: true });
			await scrollIntoReadingArea(page, codeCopy);
			const codeButton = await copyGeometry(codeCopy);
			const codeClearance = await copyClearance(code, "code");
			for (const position of codeClearance) expect(position.gap, "Copy clears the first line at every horizontal position").toBeGreaterThanOrEqual(0);
			await capture(page, testInfo, "long-code-start", { codeButton, codeClearance });
			const codeOverflow = await code.evaluate(wrapper => {
				const scroll = [...wrapper.querySelectorAll<HTMLElement>("*")].find(element => element.scrollWidth > element.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(element).overflowX));
				if (!scroll) return null;
				scroll.scrollLeft = scroll.scrollWidth;
				return { clientWidth: scroll.clientWidth, scrollWidth: scroll.scrollWidth, scrollLeft: scroll.scrollLeft };
			});
			expect(codeOverflow, "Long code has an internal horizontal scroller").not.toBeNull();
			expect(codeOverflow!.scrollLeft).toBeGreaterThan(0);
			const codeEnd = await code.evaluate(wrapper => {
				const texts = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT);
				let text: Node | null;
				while ((text = texts.nextNode())) {
					if (!text.textContent?.includes("capteur_temperature")) continue;
					const range = document.createRange();
					range.setStart(text, text.textContent.length - 1); range.setEnd(text, text.textContent.length);
					const end = range.getBoundingClientRect(), frame = wrapper.getBoundingClientRect();
					const icon = wrapper.querySelector('[data-testid="md-copy"] svg')!.getBoundingClientRect();
					return { visible: end.left >= frame.left && end.right <= frame.right,
						coveredByIcon: end.left < icon.right && end.right > icon.left && end.top < icon.bottom && end.bottom > icon.top,
						end: end.toJSON(), icon: icon.toJSON() };
				}
				return null;
			});
			await capture(page, testInfo, "long-code-copy", { codeOverflow, codeButton, codeEnd });
			expect(codeEnd).toMatchObject({ visible: true, coveredByIcon: false });
			await codeCopy.tap();
			await expect.poll(() => page.evaluate(() => (window as Window & { mobileQaCopied?: string }).mobileQaCopied)).toBe(codeSource);
			await expect(codeCopy.locator("svg")).toHaveClass(/lucide-check/);
			await expect(codeCopy.locator("svg")).toHaveClass(/lucide-copy/, { timeout: 3000 });

			const table = page.getByTestId("md-table").first();
			const tableCopy = table.getByRole("button", { name: tr("Copy table"), exact: true });
			await scrollIntoReadingArea(page, tableCopy);
			const tableClearance = await copyClearance(table, "table");
			for (const position of tableClearance) expect(position.gap, "Copy clears every table header at every horizontal position").toBeGreaterThanOrEqual(0);
			await capture(page, testInfo, "table-copy-clearance", { tableClearance });
			await tableCopy.tap();
			const copiedTable = await page.evaluate(() => (window as Window & { mobileQaCopied?: string }).mobileQaCopied);
			expect(copiedTable).toContain("Point du circuit");
			expect(copiedTable).toContain("Trois virgule trois volts");
			const math = page.getByTestId("md-math").first();
			const mathCopy = math.getByRole("button", { name: tr("Copy equation source"), exact: true });
			await scrollIntoReadingArea(page, mathCopy); await mathCopy.tap();
			await expect.poll(() => page.evaluate(() => (window as Window & { mobileQaCopied?: string }).mobileQaCopied)).toBe(equationSource);
			await noPageOverflow(page);
			await testInfo.attach("technical-content-geometry", { body: JSON.stringify({ diagrams, codeOverflow, codeButton, codeEnd, codeClearance, tableClearance }, null, 2), contentType: "application/json" });
			expect(codeButton).toMatchObject({ inside: true, hit: true });
			expect(codeButton.width).toBeGreaterThanOrEqual(43.5);
			expect(codeButton.height).toBeGreaterThanOrEqual(43.5);
			expect(codeButton.opacity, "Copy remains discoverable without hover on touch devices").toBeGreaterThanOrEqual(0.9);
		});
	}
}

test.describe("Desktop copy affordance", () => {
	test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
	test("fine-pointer hover and keyboard keep the existing compact glyph", async ({ context, page, qa }, testInfo) => {
		test.skip(testInfo.project.name === "iphone-small-webkit", "The second WebKit profile repeats the same desktop pointer check.");
		await context.addCookies([{ name: "lh-locale", value: "en", url: qa.origin }]);
		await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
		const button = page.getByTestId("md-code").filter({ hasText: "const char* diagnostic" }).first().getByRole("button", { name: "Copy code", exact: true });
		await button.scrollIntoViewIfNeeded();
		expect(await page.evaluate(() => matchMedia("(hover: hover)").matches && !matchMedia("(pointer: coarse)").matches)).toBe(true);
		const compact = await copyGeometry(button);
		expect(compact.width).toBe(24); expect(compact.height).toBe(24); expect(compact.opacity).toBe(0);
		await button.hover();
		await expect.poll(() => button.evaluate(element => Number(getComputedStyle(element).opacity))).toBe(1);
		const glyph = await button.locator("svg").boundingBox();
		expect(glyph?.width).toBe(14); expect(glyph?.height).toBe(14);
		await capture(page, testInfo, "desktop-code-copy-hover", { compact, glyph });
		await page.mouse.move(0, 0);
		await page.keyboard.press("Tab"); await button.focus();
		await expect.poll(() => button.evaluate(element => Number(getComputedStyle(element).opacity))).toBe(1);
		await noPageOverflow(page);
	});
});
