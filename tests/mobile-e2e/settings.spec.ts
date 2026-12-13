import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { translateUi } from "./i18n";
import type { UiLocale } from "../../lib/i18n";
import type { ModelCatalogResponse, StudyReminderStatus } from "../../src/core";
import { test, expect } from "./fixtures";

test.use({ reducedMotion: "reduce" });

async function insideViewport(target: Locator) {
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const viewport = window.visualViewport;
		const left = viewport?.offsetLeft ?? 0;
		const top = viewport?.offsetTop ?? 0;
		return box.left >= left - 0.5 && box.right <= left + (viewport?.width ?? innerWidth) + 0.5
			&& box.top >= top - 0.5 && box.bottom <= top + (viewport?.height ?? innerHeight) + 0.5;
	})).toBe(true);
}

/** Geometry regression only: no headless emulation produces a real UIKit or Gboard keyboard. */
async function visualHeight(page: Page, height: number | null, offsetTop = 0) {
	await page.evaluate(({ height, offsetTop }) => {
		const viewport = window.visualViewport;
		if (!viewport) throw new Error("Visual viewport is required for the settings geometry regression");
		if (height === null) {
			Reflect.deleteProperty(viewport, "height");
			Reflect.deleteProperty(viewport, "offsetTop");
		} else Object.defineProperties(viewport, {
			height: { configurable: true, get: () => height },
			offsetTop: { configurable: true, get: () => offsetTop },
		});
		viewport.dispatchEvent(new Event("resize"));
		viewport.dispatchEvent(new Event("scroll"));
	}, { height, offsetTop });
}

async function touchTarget(target: Locator) {
	await target.scrollIntoViewIfNeeded();
	await expect(target).toBeVisible();
	await insideViewport(target);
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		return { width: box.width >= 43.5, height: box.height >= 43.5, hit: hit !== null && (hit === element || element.contains(hit)) };
	})).toEqual({ width: true, height: true, hit: true });
}

async function openSettings(page: Page, locale: UiLocale) {
	const entry = page.getByTestId("settings-entry");
	if (!await entry.isVisible()) {
		await page.getByRole("button", { name: translateUi("Open sidebar", locale), exact: true }).click();
		await page.getByTestId("mobile-course-more").click();
	}
	await entry.click();
	await expect(page.getByTestId("settings-dialog")).toBeVisible();
	await expect(page.getByTestId("settings-nav")).toBeVisible();
	await expect(page.getByTestId("settings-content")).toBeHidden();
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path, animations: "disabled" });
	await testInfo.attach(name, { path, contentType: "image/png" });
	await testInfo.attach(`${name}-geometry`, { contentType: "application/json", body: JSON.stringify(await page.locator("[data-testid='settings-dialog'], [data-testid='setup-dialog'], [data-testid='reminder-dialog']").evaluateAll(nodes => nodes.map(node => ({
		id: (node as HTMLElement).dataset.testid,
		box: node.getBoundingClientRect().toJSON(),
		width: node.clientWidth,
		scrollWidth: node.scrollWidth,
	}))), null, 2) });
}

async function accessible(page: Page, selector: string, testInfo: TestInfo) {
	const result = await new AxeBuilder({ page }).include(selector).analyze();
	await testInfo.attach("settings-axe", { body: JSON.stringify(result.violations, null, 2), contentType: "application/json" });
	expect(result.violations.filter(violation => violation.impact === "critical" || violation.impact === "serious")).toEqual([]);
}

for (const locale of ["fr", "en"] as const) {
	const tr = (text: string, values?: Record<string, string | number>) => translateUi(text, locale, values);
	test.describe(`Mobile settings · ${locale}`, () => {
		test.beforeEach(async ({ context, qa }) => {
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
			await qa.request("/api/settings/appearance", { method: "PUT", body: { theme: locale === "fr" ? "default" : "catppuccin-latte" } });
		});

		test("first connection controls remain reachable in portrait and landscape without signing in", async ({ page, qa }, testInfo) => {
			const catalog = await (await qa.request("/api/models")).json();
			// Read-only UI state: do not remove the fixture's local endpoint or
			// start any subscription, key, permission, or OAuth transaction.
			await page.route("**/api/models", route => route.fulfill({ json: { ...catalog, providers: [], models: [], slots: { strong: null, cheap: null, vision: null } } }));
			await page.goto(qa.origin, { waitUntil: "networkidle" });
			await touchTarget(page.getByTestId("setup-cta-keys"));
			await page.getByTestId("setup-cta-keys").click();
			await touchTarget(page.getByTestId("setup-close"));
			await touchTarget(page.getByTestId("setup-key-provider"));
			await touchTarget(page.getByTestId("chatgpt-login"));
			await capture(page, testInfo, "first-connection-portrait");
			await visualHeight(page, 320);
			await insideViewport(page.getByTestId("setup-dialog"));
			await touchTarget(page.getByTestId("setup-close"));
			await capture(page, testInfo, "first-connection-visual-viewport");
			await visualHeight(page, 320, 64);
			await insideViewport(page.getByTestId("setup-dialog"));
			await touchTarget(page.getByTestId("setup-close"));
			await visualHeight(page, null);
			await page.setViewportSize({ width: 844, height: 390 });
			await touchTarget(page.getByTestId("setup-dialog").getByRole("button", { name: tr("Connect"), exact: true }).last());
			await touchTarget(page.getByTestId("setup-close"));
			await capture(page, testInfo, "first-connection-landscape");
			await page.getByTestId("setup-close").click();
			await expect(page.getByTestId("setup-dialog")).toHaveCount(0);
		});

		test("searches and saves all three synthetic model roles, with recovery from a failed save", async ({ page, qa }, testInfo) => {
			await qa.request("/api/settings/models", { method: "PUT", body: {} });
			await page.goto(qa.origin, { waitUntil: "networkidle" });
			await page.getByTestId("setup-cta").click();
			for (const slot of ["strong", "cheap", "vision"] as const) {
				const trigger = page.getByTestId(`setup-trigger-${slot}`);
				await touchTarget(trigger);
				await trigger.click();
				await insideViewport(page.getByTestId(`setup-menu-${slot}`));
				const search = page.getByTestId("model-search");
				await touchTarget(search);
				await search.fill("no-such-mobile-qa-model");
				await expect(page.getByTestId(`setup-menu-${slot}`)).toContainText(tr("No models match."));
				await search.fill(qa.manifest.models[slot]);
				await search.press("ArrowDown");
				await search.press("Enter");
				await expect(trigger).toHaveAttribute("aria-expanded", "false");
				await touchTarget(page.getByTestId(`setup-thinking-${slot}`));
			}
			const save = page.getByTestId("setup-save");
			await touchTarget(save);
			await page.route("**/api/settings/models", route => route.fulfill({ status: 503, json: { error: "Synthetic save failure" } }), { times: 1 });
			const failed = page.waitForResponse(response => response.url().endsWith("/api/settings/models") && response.status() === 503);
			await save.click();
			await failed;
			await expect(page.getByTestId("setup-dialog")).toBeVisible();
			await expect(save).toBeEnabled();
			await capture(page, testInfo, "model-save-recovery");
			await save.click();
			await expect(page.getByTestId("setup-dialog")).toHaveCount(0);
			const stored = await (await qa.request("/api/settings")).json();
			for (const slot of ["strong", "cheap", "vision"] as const) expect(stored.settings.models[slot].model.id).toBe(qa.manifest.models[slot]);
		});

		test("keeps long model identifiers, advanced controls and menus inside the settings panel", async ({ page, qa }, testInfo) => {
			const catalog: ModelCatalogResponse = await (await qa.request("/api/models")).json();
			const stored = await (await qa.request("/api/settings")).json();
			const base = catalog.models.find(model => model.id === qa.manifest.models.strong)!;
			expect(base).toBeTruthy();
			const model = { ...base, id: "synthetic-mobile-model-with-a-very-long-provider-authored-identifier", name: "Synthetic mobile model with a deliberately long provider-authored display name" };
			const models = Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id }, thinkingLevel: "off" }]));
			// Long provider text is a display-only fixture. No unregistered
			// model identity is sent to the settings API or inference service.
			await page.route("**/api/models", route => route.fulfill({ json: { ...catalog, models: [model], slots: models } }));
			await page.route("**/api/settings", route => route.fulfill({ json: { ...stored, settings: { ...stored.settings, models } } }));
			await page.goto(qa.origin, { waitUntil: "networkidle" });
			await openSettings(page, locale);
			await page.getByTestId("settings-nav-agent").click();
			await visualHeight(page, 320);
			await insideViewport(page.getByTestId("settings-dialog"));
			await touchTarget(page.getByTestId("settings-close"));
			await capture(page, testInfo, "settings-visual-viewport");
			await visualHeight(page, null);
			const height = page.viewportSize()!.height;
			await page.setViewportSize({ width: 320, height });
			for (const slot of ["strong", "cheap", "vision"] as const) {
				await touchTarget(page.getByTestId(`slot-model-${slot}`));
				const thinking = page.getByTestId(`slot-thinking-${slot}`);
				await touchTarget(thinking);
				const value = thinking.locator(":scope > span:first-child");
				await expect(value).toHaveText(tr("off"));
				await expect.poll(() => value.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
				await expect.poll(() => page.getByTestId(`slot-row-${slot}`).evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
			}
			await page.getByTestId("models-advanced").click();
			await touchTarget(page.getByTestId("slot-cache-strong"));
			await page.getByTestId("slot-thinking-strong").click();
			await insideViewport(page.getByTestId("slot-thinking-menu-strong"));
			await touchTarget(page.getByTestId("thinking-option-off"));
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("settings-dialog")).toBeVisible();
			await page.getByTestId("slot-model-strong").click();
			await insideViewport(page.getByTestId("slot-model-menu-strong"));
			await capture(page, testInfo, "long-model-menu-320");
			await page.keyboard.press("Escape");
			await capture(page, testInfo, "long-model-controls-320");
			await page.setViewportSize({ width: 390, height });
			for (const slot of ["strong", "cheap", "vision"] as const) {
				await touchTarget(page.getByTestId(`slot-model-${slot}`));
				await touchTarget(page.getByTestId(`slot-thinking-${slot}`));
			}
			await touchTarget(page.getByTestId("slot-cache-strong"));
			await capture(page, testInfo, "long-model-controls-390");
		});

		test("keeps compact switch rails inside full touch targets and exposes settings actions", async ({ page, qa }, testInfo) => {
			await page.goto(qa.origin, { waitUntil: "networkidle" });
			await openSettings(page, locale);
			const index = page.getByTestId("settings-nav");
			await expect.poll(() => index.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
			await capture(page, testInfo, "settings-index");
			for (const section of ["agent", "appearance", "graph"] as const) {
				const entry = page.getByTestId(`settings-nav-${section}`);
				await touchTarget(entry);
				await entry.tap();
				await expect(index).toBeHidden();
				await expect(page.getByTestId(`section-${section}`)).toBeVisible();
				const back = page.getByTestId("settings-back");
				await expect(back).toBeFocused();
				await touchTarget(back);
				for (const toggle of await page.getByTestId("settings-content").getByRole("switch").all()) {
					if (!await toggle.isEnabled()) continue;
					await touchTarget(toggle);
					const rail = await toggle.locator(":scope > span").evaluate(node => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }));
					expect(rail).toEqual({ width: 32, height: 18 });
				}
				if (section === "agent") {
					await touchTarget(page.getByTestId("models-advanced"));
					await touchTarget(page.getByRole("button", { name: tr("Refresh model catalog"), exact: true }));
					for (const radio of await page.getByTestId("settings-content").getByRole("radio").all()) await touchTarget(radio);
				}
				if (section === "appearance") {
					await touchTarget(page.getByTestId("theme-export"));
					await touchTarget(page.getByTestId("colors-reset"));
				}
				await back.tap();
				await expect(entry).toBeFocused();
				await expect(page.getByTestId("settings-content")).toBeHidden();
			}
			await page.getByTestId("settings-nav-keyboard").click();
			await touchTarget(page.getByTestId("kbd-rebind-open-settings"));
			await touchTarget(page.getByTestId("kbd-rebind-plugin:drawing-pad:draw"));
			await touchTarget(page.getByTestId("kbd-clear-plugin:drawing-pad:draw"));
			await capture(page, testInfo, "keyboard-settings-targets");
		});

		test("preserves reminder drafts and cancels a nested device confirmation in a short viewport", async ({ page, qa }, testInfo) => {
			const initial: StudyReminderStatus = await (await qa.request("/api/study/reminders")).json();
			expect(initial.availability).toBe("available");
			expect(initial.preferences.enabled).toBe(false);
			expect(initial.devices).toEqual([]);
			const deviceLabel = "Fixture_iPhone_" + "x".repeat(65);
			await page.route("**/api/study/reminders", route => route.fulfill({ json: { ...initial, devices: [{
				id: "a".repeat(64), label: deviceLabel, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
				lastAttemptAt: null, lastAcceptedAt: null, lastResult: null, needsRenewal: false,
			}] } }));
			await page.goto(qa.origin, { waitUntil: "networkidle" });
			await openSettings(page, locale);
			await page.getByTestId("settings-nav-general").click();
			await page.getByRole("button", { name: tr("Configure reminders"), exact: true }).click();
			const dialog = page.getByTestId("reminder-dialog");
			await expect(dialog).toBeVisible();
			const zone = dialog.getByLabel(tr("Time zone"), { exact: true });
			const draftZone = locale === "fr" ? "America/Argentina/Buenos_Aires" : "Pacific/Chatham";
			await zone.fill(draftZone);
			await dialog.getByLabel(tr("Device name"), { exact: true }).fill("Synthetic phone");
			// This is a real resize/short-viewport regression. Headless device
			// emulation does not provide the iPhone or Android software keyboard.
			await page.setViewportSize({ width: 320, height: 420 });
			await touchTarget(dialog.getByRole("button", { name: tr("Save reminder schedule"), exact: true }));
			await capture(page, testInfo, "reminders-short-viewport");
			await page.setViewportSize({ width: 390, height: 844 });
			await visualHeight(page, 320);
			await insideViewport(dialog);
			await touchTarget(zone);
			await touchTarget(dialog.getByRole("button", { name: tr("Save reminder schedule"), exact: true }));
			await capture(page, testInfo, "reminders-visual-viewport");
			await visualHeight(page, null);
			await page.setViewportSize({ width: 320, height: 420 });
			await dialog.getByRole("button", { name: tr("Close"), exact: true }).click();
			await touchTarget(dialog.getByRole("button", { name: tr("Keep editing"), exact: true }));
			await dialog.getByRole("button", { name: tr("Keep editing"), exact: true }).click();
			await expect(zone).toHaveValue(draftZone);
			const remove = dialog.getByRole("button", { name: tr("Disable reminders on {device}", { device: deviceLabel }), exact: true });
			// Record focus at click delivery, before React opens the child.
			// Pointer activation differs between the tested browser engines.
			const pointerOpener = await remove.evaluateHandle(button => {
				const captured = { element: null as Element | null };
				button.addEventListener("click", () => { captured.element = document.activeElement; }, { capture: true, once: true });
				return captured;
			});
			await remove.click();
			const title = page.getByRole("heading", { name: tr("Disable reminders on {device}?", { device: deviceLabel }), exact: true });
			await expect(title).toBeVisible();
			await insideViewport(title.locator(".."));
			await expect.poll(() => title.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
			const cancel = page.getByRole("button", { name: tr("Cancel"), exact: true });
			await touchTarget(cancel);
			await capture(page, testInfo, "reminder-device-confirmation");
			await cancel.click();
			await expect(title).toHaveCount(0);
			await expect.poll(() => pointerOpener.evaluate(captured => captured.element !== null && captured.element.isConnected && captured.element === document.activeElement)).toBe(true);
			await pointerOpener.dispose();
			await expect(zone).toHaveValue(draftZone);
			// The keyboard branch establishes a real focused opener, then
			// requires the exact same button after cancellation.
			await remove.focus();
			await expect(remove).toBeFocused();
			await remove.press("Enter");
			await expect(title).toBeVisible();
			await cancel.click();
			await expect(title).toHaveCount(0);
			await expect(remove).toBeFocused();
			await expect(zone).toHaveValue(draftZone);
			await dialog.getByRole("button", { name: tr("Close"), exact: true }).click();
			await dialog.getByRole("button", { name: tr("Discard changes"), exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByTestId("settings-dialog")).toBeVisible();
			await page.getByRole("button", { name: tr("Configure reminders"), exact: true }).click();
			await accessible(page, "[data-testid='reminder-dialog']", testInfo);
			const final: StudyReminderStatus = await (await qa.request("/api/study/reminders")).json();
			expect(final.preferences).toEqual(initial.preferences);
			expect(final.devices).toEqual([]);
		});
	});
}
