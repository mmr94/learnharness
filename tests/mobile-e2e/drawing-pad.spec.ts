import type { Locator, Page, TestInfo } from "@playwright/test";
import { translateUi } from "./i18n";
import { test, expect } from "./fixtures";

const labels = {
	fr: { draw: /^Dessiner(?:\s|$)/, title: "Bloc de dessin", pen: "Stylo", eraser: "Gomme", hand: "Main", undo: "Annuler", clear: "Effacer" },
	en: { draw: /^Draw(?:\s|$)/, title: "Drawing pad", pen: "Pen", eraser: "Eraser", hand: "Hand", undo: "Undo", clear: "Clear" },
} as const;
type Locale = keyof typeof labels;

async function openPad(page: Page, locale: Locale) {
	const names = labels[locale];
	const direct = page.getByRole("button", { name: names.draw });
	const more = page.getByRole("button", { name: translateUi("More plugin actions", locale), exact: true });
	await expect.poll(async () => await direct.isVisible() || await more.isVisible()).toBe(true);
	if (await direct.isVisible()) await direct.click();
	else {
		await more.click();
		await page.getByRole("menuitem", { name: names.draw }).click();
	}
	const region = page.getByRole("region", { name: names.title, exact: true });
	await expect(region.locator(".drawing-pad-paper")).toBeVisible();
	await expect(region.locator(".drawing-pad-status")).toBeHidden();
	return {
		region,
		tools: region.locator(".drawing-pad-tools"),
		canvas: region.locator(".drawing-pad-ink"),
		close: region.getByRole("button", { name: translateUi("Close", locale), exact: true }),
	};
}

async function touchTarget(target: Locator) {
	await target.scrollIntoViewIfNeeded();
	await expect(target).toBeVisible();
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		const disabled = element instanceof HTMLButtonElement && element.disabled;
		return {
			width: box.width >= 43.5,
			height: box.height >= 43.5,
			inside: box.left >= -0.5 && box.right <= innerWidth + 0.5 && box.top >= -0.5 && box.bottom <= innerHeight + 0.5,
			hit: disabled || (hit !== null && (hit === element || element.contains(hit))),
		};
	})).toEqual({ width: true, height: true, inside: true, hit: true });
}

async function inkPixels(canvas: Locator) {
	return canvas.evaluate(element => {
		const node = element as HTMLCanvasElement;
		const data = node.getContext("2d")!.getImageData(0, 0, node.width, node.height).data;
		let count = 0;
		for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) count++;
		return count;
	});
}

async function evidence(page: Page, testInfo: TestInfo, name: string) {
	await testInfo.attach(`${name}-geometry`, {
		body: JSON.stringify(await page.evaluate(() => ({
			viewport: { width: innerWidth, height: innerHeight },
			documentWidth: document.documentElement.scrollWidth,
			tools: [...document.querySelectorAll(".drawing-pad-tools button")].map(button => ({
				label: button.getAttribute("aria-label") || button.textContent,
				box: button.getBoundingClientRect().toJSON(),
			})),
			canvas: document.querySelector(".drawing-pad-ink")?.getBoundingClientRect().toJSON(),
		})), null, 2),
		contentType: "application/json",
	});
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(name, { path, contentType: "image/png" });
}

for (const locale of ["fr", "en"] as const) {
	test.describe(`Drawing Pad · ${locale}`, () => {
		test.beforeEach(async ({ context, qa }) => {
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		});

		test("tools and close remain reachable on narrow, landscape and short surfaces", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
			const pad = await openPad(page, locale);
			const names = labels[locale];
			for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 844, height: 390 }, { width: 390, height: 320 }]) {
				await page.setViewportSize(viewport);
				await evidence(page, testInfo, `pad-${viewport.width}x${viewport.height}`);
				for (const name of [names.pen, names.eraser, names.hand, names.undo, names.clear]) {
					await touchTarget(pad.tools.getByRole("button", { name, exact: true }));
				}
				await touchTarget(pad.close);
				await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
			}
			const hand = pad.tools.getByRole("button", { name: names.hand, exact: true });
			await hand.focus();
			await expect(hand).toBeFocused();
			await page.keyboard.press("Space");
			await expect(pad.tools).toHaveAttribute("aria-label", new RegExp(names.hand));
			await pad.close.click();
			await expect(pad.region).toHaveCount(0);
			await expect(page.getByTestId("question-dock")).toBeVisible();
		});

		test("finger ink, whole-stroke erase, Undo and PNG refusal retain the native draft", async ({ page, context, browserName, qa }, testInfo) => {
			test.skip(!testInfo.project.use.hasTouch, "This scenario requires the browser's touch input, not synthetic DOM pointer events.");
			await page.setViewportSize({ width: 320, height: 568 });
			await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
			let pad = await openPad(page, locale);
			const names = labels[locale];
			const button = (name: string) => pad.tools.getByRole("button", { name, exact: true });
			await expect.poll(() => inkPixels(pad.canvas)).toBe(0);
			const canvasBox = await pad.canvas.boundingBox();
			if (!canvasBox) throw new Error("The drawing canvas is not visible");
			const start = { x: canvasBox.x + canvasBox.width * 0.25, y: canvasBox.y + canvasBox.height * 0.6 };
			const end = { x: canvasBox.x + canvasBox.width * 0.6, y: start.y + 18 };
			const scrollBefore = await page.evaluate(() => [scrollX, scrollY]);
			// Playwright touch taps exercise native browser touch input on both
			// engines. Chromium additionally supplies a complete finger drag via
			// CDP. Neither is proof of UIKit or an installed iPhone PWA gesture.
			const cdp = browserName === "chromium" ? await context.newCDPSession(page) : undefined;
			if (cdp && await pad.tools.evaluate(element => element.scrollWidth > element.clientWidth)) {
				const tools = await pad.tools.boundingBox();
				if (!tools) throw new Error("The drawing toolbar is not visible");
				const right = { x: tools.x + tools.width - 30, y: tools.y + tools.height / 2 };
				await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ id: 16, ...right }] });
				await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ id: 16, x: right.x - 100, y: right.y }] });
				await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
				await expect.poll(() => pad.tools.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
				await expect.poll(() => inkPixels(pad.canvas)).toBe(0);
			}
			const gesture = async (from = start, to = end) => {
				if (!cdp) { await page.touchscreen.tap(from.x, from.y); return; }
				await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ id: 17, ...from }] });
				await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ id: 17, x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }] });
				await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ id: 17, ...to }] });
				await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			};
			await gesture();
			await expect.poll(() => inkPixels(pad.canvas)).toBeGreaterThan(0);
			await expect(button(names.undo)).toBeEnabled();
			await expect.poll(() => page.evaluate(() => [scrollX, scrollY])).toEqual(scrollBefore);
			await button(names.undo).click();
			await expect.poll(() => inkPixels(pad.canvas)).toBe(0);
			await gesture();
			await button(names.eraser).click();
			await gesture();
			await expect.poll(() => inkPixels(pad.canvas)).toBe(0);
			await button(names.undo).click();
			await expect.poll(() => inkPixels(pad.canvas)).toBeGreaterThan(0);
			await button(names.clear).click();
			await expect.poll(() => inkPixels(pad.canvas)).toBe(0);
			await expect(button(names.undo)).toBeDisabled();
			if (cdp) {
				await button(names.hand).click();
				const background = pad.region.locator(".drawing-pad-background");
				const before = await background.evaluate(element => element.getBoundingClientRect().x);
				await gesture(start, { x: start.x + 48, y: start.y + 24 });
				await expect.poll(() => background.evaluate(element => element.getBoundingClientRect().x)).toBeCloseTo(before + 48, 0);
				await expect.poll(() => inkPixels(pad.canvas)).toBe(0);
				await expect(button(names.undo)).toBeDisabled();
			}
			await button(names.pen).click();
			await gesture();
			await expect.poll(() => inkPixels(pad.canvas)).toBeGreaterThan(0);
			await expect(button(names.undo)).toBeEnabled();
			await evidence(page, testInfo, "finger-ink");
			await pad.close.click();
			const posts: { png: boolean; width: number; height: number }[] = [];
			// Inspect only the native frontend envelope, then refuse locally. No
			// model or assessment is needed to verify the exported PNG channel.
			await page.route(`${qa.origin}/api/chat`, async route => {
				if (route.request().method() !== "POST") { await route.continue(); return; }
				const body = route.request().postDataJSON() as { input?: { type?: string; answer?: { images?: { answer?: { mimeType?: string; data?: string }[] } } } };
				const image = body.input?.answer?.images?.answer?.[0];
				const bytes = Buffer.from(image?.data ?? "", "base64");
				const png = image?.mimeType === "image/png" && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
				posts.push({ png, width: png ? bytes.readUInt32BE(16) : 0, height: png ? bytes.readUInt32BE(20) : 0 });
				await route.fulfill({ status: 503, contentType: "text/plain", body: "Synthetic mobile QA refusal; the drawing must remain available." });
			});
			await page.getByTestId("question-dock").getByRole("button", { name: translateUi("Submit answer", locale), exact: true }).click();
			await expect.poll(() => posts.length).toBe(1);
			expect(posts[0]?.png).toBe(true);
			expect(posts[0]?.width).toBeGreaterThan(0);
			expect(posts[0]?.height).toBeGreaterThan(0);
			expect(Math.max(posts[0]!.width, posts[0]!.height)).toBeLessThanOrEqual(2000);
			pad = await openPad(page, locale);
			await expect.poll(() => inkPixels(pad.canvas)).toBeGreaterThan(0);
			await evidence(page, testInfo, "refused-png-retained");
			await pad.close.click();
			await expect(pad.region).toHaveCount(0);
			await cdp?.detach();
		});
	});
}
