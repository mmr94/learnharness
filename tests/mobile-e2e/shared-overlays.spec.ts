import type { Locator, Page, TestInfo } from "@playwright/test";
import { translateUi } from "./i18n";
import { test, expect } from "./fixtures";

async function insideHorizontalMargins(menu: Locator) {
	await expect.poll(() => menu.evaluate(element => {
		const box = element.getBoundingClientRect();
		return box.left >= 7.5 && box.right <= innerWidth - 7.5;
	})).toBe(true);
}

async function evidence(page: Page, menu: Locator, testInfo: TestInfo) {
	await testInfo.attach("menu-geometry", {
		body: JSON.stringify(await menu.evaluate(element => ({
			viewport: { width: innerWidth, height: innerHeight },
			menu: element.getBoundingClientRect().toJSON(),
			anchor: document.querySelector('[data-testid="slot-model-strong"]')?.getBoundingClientRect().toJSON(),
			popupHost: element.parentElement?.getAttribute("data-interaction-popup-host"),
			focused: document.activeElement?.getAttribute("data-testid"),
		})), null, 2), contentType: "application/json",
	});
	const path = testInfo.outputPath("model-menu.png");
	await page.screenshot({ path });
	await testInfo.attach("model-menu", { path, contentType: "image/png" });
}

for (const locale of ["fr", "en"] as const) {
	const tr = (text: string) => translateUi(text, locale);
	for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
		test(`Shared model popup · ${locale} · ${viewport.width}px`, async ({ page, context, qa }, testInfo) => {
			await page.setViewportSize(viewport);
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
			await page.goto(`${qa.origin}/`);
			const mobile = viewport.width < 928;
			const opener = page.getByRole("button", { name: tr("Open sidebar"), exact: true });
			if (mobile) {
				await opener.focus();
				await expect(opener).toBeFocused();
				await opener.press("Enter");
				await page.getByTestId("mobile-course-more").click();
			}
			const navigation = page.locator('[role="dialog"]').filter({ has: page.locator(".lh-mobile-navigation") });
			// These assertions exercise keyboard focus restoration. A Safari
			// touch activation does not focus buttons before opening a modal.
			const settingsEntry = page.getByTestId("settings-entry");
			await settingsEntry.focus();
			await expect(settingsEntry).toBeFocused();
			await settingsEntry.press("Enter");
			await expect(page.getByTestId("settings-dialog")).toBeVisible();
			if (mobile) {
				await expect(navigation).toHaveAttribute("inert", "");
				await expect(navigation).toHaveAttribute("aria-hidden", "true");
				await expect(page.getByTestId("settings-content")).toBeHidden();
			}
			await page.getByTestId("settings-nav-agent").click();
			if (mobile) await expect(page.getByTestId("settings-back")).toBeFocused();
			await page.getByTestId("slot-model-strong").click();
			const menu = page.getByTestId("slot-model-menu-strong");
			const search = page.getByTestId("model-search");
			await expect(menu).toBeVisible();
			await expect(search).toBeFocused();
			await insideHorizontalMargins(menu);
			expect(await menu.evaluate(element => ({
				owned: element.parentElement?.hasAttribute("data-interaction-popup-host"),
				modal: element.closest('[role="dialog"]')?.getAttribute("aria-modal"),
			}))).toEqual({ owned: true, modal: "true" });
			await evidence(page, menu, testInfo);

			// A collision re-placement must preserve the user's search and focus.
			await search.fill("qa");
			await page.setViewportSize({ width: 320, height: 640 });
			await insideHorizontalMargins(menu);
			await expect(search).toHaveValue("qa");
			await expect(search).toBeFocused();
			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);
			await expect(page.getByTestId("settings-dialog")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
			if (mobile) {
				await expect(navigation).toHaveAttribute("aria-modal", "true");
				await expect(navigation).not.toHaveAttribute("inert");
				await expect(page.getByTestId("mobile-course-more")).toBeFocused();
				await page.keyboard.press("Escape");
				await expect(navigation).toHaveCount(0);
				await expect(opener).toBeFocused();
			}
		});
	}
}
