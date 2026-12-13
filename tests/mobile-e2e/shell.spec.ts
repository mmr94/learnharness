import type { Locator, Page, TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { translateUi } from "./i18n";
import { test, expect } from "./fixtures";

/** These are browser layout regressions. The controlled visual viewport does
 * not stand in for the separate UIKit/Gboard keyboard and installed-PWA audit. */
async function visualViewport(page: Page, height: number, scale = 1, offsetTop = 0) {
	await page.evaluate(({ height, scale, offsetTop }) => {
		const viewport = window.visualViewport;
		if (!viewport) throw new Error("A visual viewport is required by this geometry test");
		Object.defineProperties(viewport, {
			height: { configurable: true, get: () => height },
			scale: { configurable: true, get: () => scale },
			offsetTop: { configurable: true, get: () => offsetTop },
		});
		viewport.dispatchEvent(new Event("resize"));
		viewport.dispatchEvent(new Event("scroll"));
	}, { height, scale, offsetTop });
}

async function touchTarget(target: Locator) {
	await target.scrollIntoViewIfNeeded();
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const viewport = window.visualViewport;
		const top = viewport?.offsetTop ?? 0;
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		return {
			wide: box.width >= 43.5,
			tall: box.height >= 43.5,
			inside: box.left >= -0.5 && box.right <= innerWidth + 0.5 && box.top >= top - 0.5 && box.bottom <= top + (viewport?.height ?? innerHeight) + 0.5,
			hit: hit !== null && (hit === element || element.contains(hit)),
		};
	})).toEqual({ wide: true, tall: true, inside: true, hit: true });
}

async function evidence(page: Page, testInfo: TestInfo, name: string) {
	await testInfo.attach(`${name}-geometry`, {
		body: JSON.stringify(await page.evaluate(() => ({
			layout: { width: innerWidth, height: innerHeight },
			visual: window.visualViewport && { height: window.visualViewport.height, top: window.visualViewport.offsetTop, scale: window.visualViewport.scale },
			mobileHeight: document.documentElement.style.getPropertyValue("--lh-mobile-height"),
			documentWidth: document.documentElement.scrollWidth,
			drawer: document.querySelector(".lh-mobile-navigation")?.getBoundingClientRect().toJSON(),
			plugin: document.querySelector("[data-plugin-view-scroll]")?.getBoundingClientRect().toJSON(),
		})), null, 2), contentType: "application/json",
	});
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(name, { path, contentType: "image/png" });
}

for (const locale of ["fr", "en"] as const) {
	const tr = (text: string, values?: Record<string, string | number>) => translateUi(text, locale, values);
	test.describe(`Mobile shell · ${locale}`, () => {
		test.beforeEach(async ({ context, qa }) => {
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		});

		test("navigation has reachable touch targets and restores focus without changing desktop preference", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}/`);
			const opener = page.getByRole("button", { name: tr("Open sidebar"), exact: true });
			await touchTarget(opener);
			const preference = await page.evaluate(() => localStorage.getItem("lh:sidebar-open"));
			await opener.click();
			const navigation = page.getByRole("dialog", { name: tr("My courses"), exact: true });
			await expect(navigation).toBeVisible();
			const search = navigation.getByRole("textbox", { name: tr("Search sessions"), exact: true });
			await expect(search).not.toBeFocused();
			await touchTarget(search);
			await search.fill("QA mobile search");
			const clear = navigation.getByRole("button", { name: tr("Clear session search"), exact: true });
			await touchTarget(clear);
			await evidence(page, testInfo, "navigation-search");
			await clear.click();
			await expect(search).toBeFocused();
			await expect(search).toHaveValue("");
			await expect(navigation.locator("[data-session-id]")).toHaveCount(qa.manifest.navigation.count);
			await search.dispatchEvent("keydown", { key: "ArrowDown", code: "ArrowDown", isComposing: true });
			await expect(navigation.getByTestId("session-row-kbd")).toHaveCount(0);
			await search.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
			await expect(page).toHaveURL(`${qa.origin}/`);
			await expect(search).toBeFocused();
			await expect(navigation.getByTestId("mobile-tabs").getByRole("link")).toHaveCount(4);
			await touchTarget(navigation.getByRole("button", { name: tr("Close sidebar"), exact: true }));
			await touchTarget(navigation.getByTestId("mobile-course-create"));
			await touchTarget(navigation.getByTestId("mobile-course-more"));
			await evidence(page, testInfo, "navigation");
			const accessibility = await new AxeBuilder({ page }).include(".lh-mobile-navigation").analyze();
			await testInfo.attach("navigation-axe", { body: JSON.stringify(accessibility, null, 2), contentType: "application/json" });
			expect(accessibility.violations).toEqual([]);
			await expect(page.getByRole("tooltip").filter({ hasText: tr("Search sessions") })).toHaveCount(0);
			await navigation.getByRole("button", { name: tr("Close sidebar"), exact: true }).click();
			await expect(navigation).toHaveCount(0);
			await expect(opener).toBeFocused();
			expect(await page.evaluate(() => localStorage.getItem("lh:sidebar-open"))).toBe(preference);
			await opener.click();
			await navigation.getByTestId("mobile-course-more").click();
			await page.getByRole("link", { name: tr("Practical sheets"), exact: true }).click();
			await expect(page).toHaveURL(`${qa.origin}${qa.manifest.paths.library}`);
			await expect(navigation).toHaveCount(0);
			expect(await page.evaluate(() => localStorage.getItem("lh:sidebar-open"))).toBe(preference);
		});

		test("Learn opens courses without losing a draft, with creation and filter actions", async ({ page, qa }) => {
			await page.goto(`${qa.origin}/chat/new`);
			const editor = page.getByTestId("composer").locator("[contenteditable=true]");
			await editor.fill("QA draft retained");
			const learn = page.getByTestId("mobile-tabs").getByRole("link", { name: tr("Learn"), exact: true });
			await learn.focus();
			await learn.press("Enter");
			const navigation = page.getByRole("dialog", { name: tr("My courses"), exact: true });
			await expect(navigation).toBeVisible();
			await expect(navigation.getByTestId("mobile-tabs").getByRole("link")).toHaveCount(4);
			await expect(navigation.locator("[data-session-id]")).toHaveCount(qa.manifest.navigation.count);
			await expect(navigation.getByRole("textbox", { name: tr("Search sessions"), exact: true })).not.toBeFocused();
			await navigation.getByTestId("mobile-course-create").click();
			for (const id of ["new-session", "new-session-practice", "sidebar-add-folder"]) await expect(page.getByTestId(id)).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(navigation).toBeVisible();
			for (const kind of ["teach", "practice", "all"] as const) {
				await navigation.getByTestId("mobile-course-more").click();
				await page.getByTestId(`kind-filter-${kind}`).click();
				await navigation.getByTestId("mobile-course-more").click();
				await expect(page.getByTestId(`kind-filter-${kind}`)).toHaveAttribute("aria-pressed", "true");
				await page.keyboard.press("Escape");
			}
			await page.keyboard.press("Escape");
			await expect(navigation).toHaveCount(0);
			await expect(learn).toBeFocused();
			await expect.poll(() => editor.innerText()).toBe("QA draft retained");
			await learn.click();
			await navigation.locator(`[data-session-id="${qa.manifest.navigation.chatId}"]`).click();
			await expect(page).toHaveURL(`${qa.origin}${qa.manifest.navigation.path}`);
			await expect(navigation).toHaveCount(0);
		});

		test("creation actions open the requested course or practice", async ({ page, qa }) => {
			for (const [action, path] of [["new-session", "/chat/new"], ["new-session-practice", "/chat/new?mode=practice"]] as const) {
				await page.goto(qa.origin);
				await page.getByRole("button", { name: tr("Open sidebar"), exact: true }).click();
				const navigation = page.getByRole("dialog", { name: tr("My courses"), exact: true });
				await navigation.getByTestId("mobile-course-create").click();
				await page.getByTestId(action).click();
				await expect(page).toHaveURL(qa.origin + path);
				await expect(navigation).toHaveCount(0);
			}
		});

		test("short viewport keeps navigation and same-route tab reachable", async ({ page, qa }) => {
			await page.setViewportSize({ width: 320, height: 360 });
			await page.goto(`${qa.origin}/`);
			const opener = page.getByRole("button", { name: tr("Open sidebar"), exact: true });
			await opener.click();
			const navigation = page.getByRole("dialog", { name: tr("My courses"), exact: true });
			await touchTarget(navigation.getByTestId("mobile-course-create"));
			await touchTarget(navigation.getByTestId("mobile-course-more"));
			await touchTarget(navigation.getByRole("textbox", { name: tr("Search sessions"), exact: true }));
			const tabs = navigation.getByTestId("mobile-tabs");
			await expect(tabs.getByRole("link")).toHaveCount(4);
			await navigation.getByTestId("mobile-course-more").click();
			const menu = navigation.getByRole("group", { name: tr("Course options"), exact: true });
			await expect(menu).toBeVisible();
			await expect.poll(async () => (await menu.boundingBox())!.y + (await menu.boundingBox())!.height <= (await tabs.boundingBox())!.y + 0.5).toBe(true);
			const settings = menu.getByTestId("settings-entry");
			await settings.scrollIntoViewIfNeeded();
			await touchTarget(settings);
			await expect.poll(() => navigation.locator(".lh-sidebar-content").evaluate(element => element.scrollTop)).toBe(0);
			await page.keyboard.press("Escape");
			await touchTarget(tabs.getByRole("link", { name: tr("Today"), exact: true }));
			await tabs.getByRole("link", { name: tr("Today"), exact: true }).click();
			await expect(navigation).toHaveCount(0);
			await expect(page).toHaveURL(`${qa.origin}/`);
		});

		test("portaled navigation and plugin page follow the app height while pinch zoom remains browser-owned", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}/`);
			const layoutHeight = page.viewportSize()!.height;
			const reducedHeight = Math.min(500, layoutHeight - 100);
			await page.getByRole("button", { name: tr("Open sidebar"), exact: true }).click();
			await visualViewport(page, reducedHeight);
			const drawer = page.locator(".lh-mobile-navigation");
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().height)).toBe(reducedHeight);
			await touchTarget(drawer.getByTestId("mobile-course-more"));
			await evidence(page, testInfo, "navigation-reduced-viewport");
			await visualViewport(page, reducedHeight, 1, 24);
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().top)).toBe(24);
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().bottom)).toBe(reducedHeight + 24);
			await touchTarget(drawer.getByRole("textbox", { name: tr("Search sessions"), exact: true }));
			await touchTarget(drawer.getByRole("button", { name: tr("Close sidebar"), exact: true }));
			await touchTarget(drawer.getByTestId("mobile-course-more"));
			await evidence(page, testInfo, "navigation-visual-origin");
			await page.evaluate(() => {
				Object.defineProperty(window.visualViewport!, "offsetTop", { configurable: true, get: () => 40 });
				window.visualViewport!.dispatchEvent(new Event("scroll"));
			});
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().top)).toBe(40);
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().bottom)).toBe(reducedHeight + 40);
			await touchTarget(drawer.getByTestId("mobile-course-more"));
			await drawer.getByRole("button", { name: tr("Close sidebar"), exact: true }).click();
			await page.goto(`${qa.origin}/plugins/flashcards/library`);
			await expect(page.locator("[data-plugin-view-scroll]")).toBeVisible();
			const tabs = page.getByTestId("mobile-tabs");
			await expect(tabs.getByRole("link")).toHaveCount(4);
			await expect(tabs.getByRole("link", { name: tr("Review"), exact: true })).toHaveAttribute("aria-current", "page");
			await touchTarget(page.getByRole("button", { name: tr("Plugin settings"), exact: true }));
			await visualViewport(page, reducedHeight);
			await expect(tabs).toBeHidden();
			await expect.poll(() => page.locator("[data-plugin-view-scroll]").evaluate(element => element.getBoundingClientRect().bottom)).toBe(reducedHeight);
			await evidence(page, testInfo, "plugin-reduced-viewport");
			await visualViewport(page, reducedHeight, 1, 24);
			await expect.poll(() => page.locator(".lh-app-shell").evaluate(element => element.getBoundingClientRect().top)).toBe(24);
			await page.evaluate(() => {
				Object.defineProperty(window.visualViewport!, "offsetTop", { configurable: true, get: () => 40 });
				window.visualViewport!.dispatchEvent(new Event("scroll"));
			});
			await expect.poll(() => page.locator("[data-plugin-view-scroll]").evaluate(element => element.getBoundingClientRect().bottom)).toBe(reducedHeight + 40);
			await evidence(page, testInfo, "app-visual-origin");
			await visualViewport(page, reducedHeight / 2, 2, 120);
			await expect.poll(() => page.locator(".lh-app-shell").evaluate(element => element.getBoundingClientRect().height)).toBe(reducedHeight);
			await expect.poll(() => page.locator(".lh-app-shell").evaluate(element => element.getBoundingClientRect().top)).toBe(40);
			await visualViewport(page, layoutHeight);
			await expect(tabs).toBeVisible();
			await expect.poll(() => tabs.evaluate(element => element.getBoundingClientRect().bottom)).toBe(layoutHeight);
			await expect.poll(() => page.evaluate(() => {
				const scroll = document.querySelector("[data-plugin-view-scroll]")!;
				const nav = document.querySelector(".lh-mobile-tabs")!;
				return Math.abs(scroll.getBoundingClientRect().bottom - nav.getBoundingClientRect().top);
			})).toBeLessThanOrEqual(1);
			expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
			const review = page.getByRole("button", { name: locale === "fr" ? "Tout réviser" : "Review all", exact: true });
			await review.focus();
			await review.press("Enter");
			const surface = page.getByRole("region", { name: locale === "fr" ? "Révision des fiches" : "Flashcard review", exact: true });
			const close = surface.getByRole("button", { name: tr("Close"), exact: true });
			await touchTarget(close);
			await evidence(page, testInfo, "plugin-surface-close");
			await close.tap();
			await expect(surface).toHaveCount(0);
			await expect(review).toBeFocused();
			const viewportMeta = await page.locator('meta[name="viewport"]').getAttribute("content");
			expect(viewportMeta).not.toMatch(/user-scalable=no|maximum-scale=1(?:,|$)/);
		});

		test("mobile open state does not replace a deliberately closed desktop sidebar", async ({ page, qa }, testInfo) => {
			await page.setViewportSize({ width: 1280, height: 800 });
			await page.goto(`${qa.origin}/`);
			await page.evaluate(() => localStorage.setItem("lh:sidebar-open", "0"));
			await page.reload();
			const opener = page.getByRole("button", { name: tr("Open sidebar"), exact: true });
			await expect(opener).toBeVisible();
			await expect.poll(() => opener.evaluate(element => element.getBoundingClientRect().width)).toBe(36);
			await page.setViewportSize({ width: 390, height: 844 });
			await touchTarget(opener);
			await opener.click();
			await expect(page.getByRole("dialog", { name: tr("My courses"), exact: true })).toBeVisible();
			await page.setViewportSize({ width: 1280, height: 800 });
			await expect(page.getByRole("dialog", { name: tr("My courses"), exact: true })).toHaveCount(0);
			await expect(opener).toBeVisible();
			expect(await page.evaluate(() => localStorage.getItem("lh:sidebar-open"))).toBe("0");
			await evidence(page, testInfo, "desktop-preference-preserved");
		});

		test("a long session list remains usable in landscape and after desktop drag-and-drop", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}/`);
			const opener = page.getByRole("button", { name: tr("Open sidebar"), exact: true });
			await opener.click();
			const drawer = page.locator(".lh-mobile-navigation");
			const rows = drawer.locator("[data-session-id]");
			await expect(rows).toHaveCount(qa.manifest.navigation.count);
			const more = drawer.getByTestId("mobile-course-more");
			const list = drawer.getByTestId("session-list");
			await expect.poll(() => list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
			const bottomSession = drawer.locator(`[data-session-id="${qa.manifest.navigation.chatId}"]`);
			await touchTarget(bottomSession);
			await touchTarget(more);
			await evidence(page, testInfo, "long-list-portrait");
			await bottomSession.click();
			await expect(page).toHaveURL(`${qa.origin}${qa.manifest.navigation.path}`);
			await expect(drawer).toHaveCount(0);
			await touchTarget(page.getByTestId("mobile-chat-menu"));

			await page.setViewportSize({ width: 844, height: 390 });
			await opener.click();
			await expect(rows).toHaveCount(qa.manifest.navigation.count);
			await touchTarget(more);
			await bottomSession.scrollIntoViewIfNeeded();
			await expect.poll(() => bottomSession.evaluate(element => {
				const box = element.getBoundingClientRect();
				const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
				return hit !== null && (hit === element || element.contains(hit));
			})).toBe(true);
			await touchTarget(more);
			await evidence(page, testInfo, "long-list-landscape");
			await bottomSession.click();
			await expect(page).toHaveURL(`${qa.origin}${qa.manifest.navigation.path}`);
			await expect(drawer).toHaveCount(0);

			// The mobile wrapper is display:contents on desktop. Exercise the
			// actual drag handlers through that unchanged tree, not CSS strings.
			await page.setViewportSize({ width: 1280, height: 800 });
			await expect.poll(() => page.getByTestId("plugin-top-bar-actions").locator(':scope > span[aria-hidden="true"]').evaluate(element => element.getBoundingClientRect().width)).toBe(36);
			await page.keyboard.press("Control+Shift+f");
			await expect(page.getByRole("textbox", { name: tr("Search sessions"), exact: true })).toBeFocused();
			await expect(page.getByRole("tooltip").filter({ hasText: tr("Search sessions") })).toBeVisible();
			await page.getByRole("button", { name: tr("Add folder"), exact: true }).click();
			const folderName = "QA shell folder";
			const name = page.getByRole("textbox", { name: tr("Source or folder name"), exact: true });
			await name.fill(folderName);
			await name.press("Enter");
			const expand = page.getByRole("button", { name: tr("Expand folder {name}", { name: folderName }), exact: true });
			await expect(expand).toBeVisible();
			const folder = page.locator('[data-testid^="sidebar-folder-row-"]').filter({ hasText: folderName });
			await folder.scrollIntoViewIfNeeded();
			const id = await page.locator('[data-testid="session-list"] [data-session-id]').evaluateAll(elements => {
				const visible = elements.find(element => {
					const box = element.getBoundingClientRect();
					const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
					return hit && (hit === element || element.contains(hit));
				});
				return visible?.getAttribute("data-session-id");
			});
			expect(id).toBeTruthy();
			const source = page.locator(`[data-source-drag-row="${id}"]`);
			await source.dragTo(folder);
			await expand.click();
			await expect(folder.locator("..").locator(`[data-session-id="${id}"]`)).toBeVisible();
			await evidence(page, testInfo, "desktop-drag-and-drop");
		});
	});
}

test("the mobile contract follows the native viewport at requested widths 927, 927.5 and 928px", async ({ page, context, qa }, testInfo) => {
	await context.addInitScript(origin => {
		if (location.origin === origin) localStorage.setItem("lh:sidebar-open", "0");
	}, qa.origin);
	await page.setViewportSize({ width: 1280, height: 1000 });
	// A browser-only same-origin parent avoids Chromium's opaque-origin local
	// network restriction. This does not install a diagnostic server route.
	const parent = `${qa.origin}/__mobile-qa-viewport-parent`;
	await page.route(parent, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" }));
	const measurements = [];
	for (const width of [927, 927.5, 928]) {
		// Playwright viewport dimensions are integers. The frame requests a
		// fractional width; WebKit may round its internal viewport to 928px.
		await page.goto(parent);
		await page.setContent(`<iframe id="boundary-frame" title="Synthetic viewport boundary" src="${qa.origin}/" style="border:0;width:${width}px;height:800px"></iframe>`);
		const frame = page.frameLocator("#boundary-frame");
		const opener = frame.locator(".lh-closed-toggle button");
		await expect(opener).toBeVisible();
		const mobile = await frame.locator(".lh-app-shell").evaluate(() => matchMedia("(width < 928px)").matches);
		if (width === 927) expect(mobile).toBe(true);
		if (width === 928) expect(mobile).toBe(false);
		await expect.poll(() => opener.evaluate(element => element.getBoundingClientRect().width)).toBe(mobile ? 44 : 36);
		await frame.locator(".lh-app-shell").evaluate(() => {
			const viewport = window.visualViewport!;
			Object.defineProperty(viewport, "height", { configurable: true, get: () => 500 });
			viewport.dispatchEvent(new Event("resize"));
		});
		await expect.poll(() => frame.locator(".lh-app-shell").evaluate(element => element.getBoundingClientRect().height)).toBe(mobile ? 500 : 800);
		measurements.push(await opener.evaluate((element, width) => ({
			requestedWidth: width,
			innerWidth,
			visualWidth: window.visualViewport?.width,
			exactFractionalViewport: matchMedia("(width: 927.5px)").matches,
			mobileQuery: matchMedia("(width < 928px)").matches,
			target: element.getBoundingClientRect().toJSON(),
			shell: document.querySelector(".lh-app-shell")!.getBoundingClientRect().toJSON(),
		}), width));
		const path = testInfo.outputPath(`boundary-${width}.png`);
		await frame.locator("html").screenshot({ path });
		await testInfo.attach(`boundary-${width}`, { path, contentType: "image/png" });
	}
	await testInfo.attach("boundary-geometry", { body: JSON.stringify(measurements, null, 2), contentType: "application/json" });
});

test.describe("CSS safe-area geometry", () => {
	test.skip(({ browserName }) => browserName !== "chromium", "CSS env emulation uses CDP; native iOS is checked separately.");
	test("emulated lateral insets bound the content and drawer while portrait and desktop retain their layout", async ({ page, context, qa }, testInfo) => {
		await context.addCookies([{ name: "lh-locale", value: "fr", url: qa.origin }]);
		await page.setViewportSize({ width: 874, height: 402 });
		await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
		const cdp = await context.newCDPSession(page);
		const insets = { top: 0, bottom: 0, left: 41, right: 29 };
		const shell = page.locator(".lh-app-shell");
		const geometry = () => shell.evaluate(element => {
			const style = getComputedStyle(element);
			return { box: element.getBoundingClientRect().toJSON(), left: Number.parseFloat(style.paddingLeft), right: Number.parseFloat(style.paddingRight) };
		});
		const measurements: unknown[] = [];
		try {
			// These are emulated CSS values, not a hardware cutout or a native
			// screenshot. Asymmetric values also detect a hard-coded inset.
			await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
			await expect.poll(async () => { const state = await geometry(); return [state.box.x, state.box.width, state.left, state.right]; }).toEqual([0, 874, 41, 29]);
			const paragraph = shell.locator("p").filter({ hasText: "Une tension représente une différence de potentiel" }).first();
			await paragraph.scrollIntoViewIfNeeded();
			const paragraphBox = (await paragraph.boundingBox())!;
			expect(paragraphBox.x).toBeGreaterThanOrEqual(insets.left);
			expect(paragraphBox.x + paragraphBox.width).toBeLessThanOrEqual(874 - insets.right);
			const buttons = await shell.locator("header").getByRole("button").evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
			expect(buttons.length).toBeGreaterThan(0);
			for (const box of buttons) {
				expect(box.left).toBeGreaterThanOrEqual(insets.left - 0.5);
				expect(box.right).toBeLessThanOrEqual(874 - insets.right + 0.5);
			}
			measurements.push({ phase: "landscape-css-env", insets, shell: await geometry(), paragraph: paragraphBox, buttons });
			await evidence(page, testInfo, "safe-area-emulated-landscape");
			await page.getByRole("button", { name: translateUi("Open sidebar", "fr"), exact: true }).click();
			const drawer = page.locator(".lh-mobile-navigation");
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().left)).toBe(0);
			await page.setViewportSize({ width: 320, height: 568 });
			await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
			const expectedWidth = 320;
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().width)).toBe(expectedWidth);
			const navigationTargets = drawer.locator("header button, [data-testid='session-list']");
			await expect(navigationTargets).not.toHaveCount(0);
			const navigationBoxes = await navigationTargets.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
			for (const box of navigationBoxes) {
				expect(box.left).toBeGreaterThanOrEqual(insets.left - 0.5);
				expect(box.right).toBeLessThanOrEqual(expectedWidth - insets.right + 0.5);
			}
			measurements.push({ phase: "narrow-css-env", insets, shell: await geometry(), drawer: await drawer.boundingBox(), navigationBoxes });
			await evidence(page, testInfo, "safe-area-emulated-drawer");
			await drawer.getByRole("button", { name: translateUi("Close sidebar", "fr"), exact: true }).click();
			await page.setViewportSize({ width: 390, height: 844 });
			await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, bottom: 0, left: 0, right: 0 } });
			await expect.poll(async () => { const state = await geometry(); return [state.box.width, state.left, state.right]; }).toEqual([390, 0, 0]);
			await page.getByRole("button", { name: translateUi("Open sidebar", "fr"), exact: true }).click();
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().left)).toBe(0);
			await expect.poll(() => drawer.evaluate(element => element.getBoundingClientRect().width)).toBe(390);
			await drawer.getByRole("button", { name: translateUi("Close sidebar", "fr"), exact: true }).click();
			measurements.push({ phase: "portrait-zero-insets", shell: await geometry() });
			await page.setViewportSize({ width: 1280, height: 800 });
			await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
			await expect.poll(async () => { const state = await geometry(); return [state.box.width, state.left, state.right]; }).toEqual([1280, 0, 0]);
			measurements.push({ phase: "desktop-insets-do-not-change-layout", insets, shell: await geometry() });
			await testInfo.attach("safe-area-css-env-geometry", { body: JSON.stringify(measurements, null, 2), contentType: "application/json" });
		} finally {
			await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
			await cdp.detach();
		}
	});
});
