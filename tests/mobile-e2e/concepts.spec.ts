import { expect, test } from "./fixtures";
import { translateUi } from "./i18n";

for (const locale of ["fr", "en"] as const) {
	test(`Mobile concepts · ${locale} · search across pages and return to the full list`, async ({ page, context, qa }) => {
		const tr = (text: string) => translateUi(text, locale);
		await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		await page.setViewportSize({ width: 320, height: 568 });
		const items = Array.from({ length: 21 }, (_, index) => ({
			kind: "graph", id: String(index), name: index === 20 ? "Électricité" : "Circuit " + index, statement: "Test " + index,
		}));
		await page.route(qa.origin + "/api/study/notions?*", async route => {
			const query = new URL(route.request().url()).searchParams;
			const offset = Number(query.get("offset")), limit = Number(query.get("limit"));
			const filtered = items.filter(item => item.name.includes(query.get("search") ?? ""));
			await route.fulfill({ json: { items: filtered.slice(offset, offset + limit), total: filtered.length,
				offset, limit, pending: 0, failed: 0, cardsUnavailable: false } });
		});
		await page.goto("/notions");
		const input = page.getByRole("textbox", { name: tr("Search concepts") });
		await expect(input).toBeInViewport({ ratio: 1 });
		await expect(page.getByText("Circuit 0", { exact: true })).toBeInViewport({ ratio: 1 });
		await expect(page.getByText("Électricité", { exact: true })).toHaveCount(0);
		await input.fill("Électricité");
		const result = page.getByText("Électricité", { exact: true });
		await expect(result).toBeInViewport({ ratio: 1 });
		await result.tap();
		await expect(page.getByText("Test 20", { exact: true })).toBeVisible();
		await input.fill("absent");
		await expect(page.getByText(tr("No matching concepts."))).toBeVisible();
		await page.getByRole("button", { name: tr("Clear search") }).tap();
		await expect(page.getByText("Circuit 0", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: tr("Next"), exact: true }).tap();
		await expect(result).toBeVisible();
		await input.fill("Circuit 0");
		await expect(page.getByText("Circuit 0", { exact: true })).toBeVisible();
		await page.getByTestId("study-options").tap();
		for (const label of ["Daily session", "Knowledge graph", "Open Flashcards"]) {
			await expect(page.getByRole("link", { name: tr(label), exact: true })).toBeInViewport({ ratio: 1 });
		}
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	});
}
