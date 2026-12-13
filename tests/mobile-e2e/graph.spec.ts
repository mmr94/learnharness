import type { GraphSnapshot } from "../../src/core/contracts/graph";
import { expect, test } from "./fixtures";
import { translateUi } from "./i18n";

const tr = (message: string) => translateUi(message, "fr");

for (const empty of [true, false]) {
	test(`mobile graph · ${empty ? "empty" : "with nodes"}`, async ({ page, context, qa }) => {
		await context.addCookies([{ name: "lh-locale", value: "fr", url: qa.origin }]);
		const nodes = empty ? [] : [{
			id: "n_mobile", name: "Loi d’Ohm", statement: "U = RI", aliases: [], provenance: [],
			createdAt: "2026-01-01T00:00:00Z",
		}];
		const snapshot: GraphSnapshot = {
			nodes, propositions: nodes, edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {},
			fileSources: {}, nodeSessions: {}, clusters: [], positions: { n_mobile: { x: 0, y: 0 } },
		};
		await page.route("**/api/graph", route => route.fulfill({ json: snapshot }));
		await page.goto("/?view=graph");
		const search = page.getByRole("textbox", { name: tr("Search nodes") });
		const menu = page.getByTestId("mobile-graph-options");
		const settings = page.getByRole("button", { name: tr("Graph display settings") });
		await expect(menu).toBeInViewport();
		await expect(menu).toHaveAttribute("aria-expanded", "false");
		await expect(page.getByTestId("import-notes")).toHaveCount(0);
		if (empty) {
			await expect(page.getByText(tr("To start a course, tap Learn, then +."))).toBeVisible();
			await expect(search).toHaveCount(0);
		} else {
			await expect(search).toBeInViewport();
			await search.fill("zzz");
			const missing = page.getByText(tr("No matching nodes."));
			await expect(missing).toBeVisible();
			await search.fill("Ohm");
			await expect(missing).toBeHidden();
			await search.blur();
		}
		await menu.tap();
		await expect(page.getByTestId("open-chain-table")).toBeInViewport();
		if (empty) await expect(settings).toHaveCount(0);
		else {
			await settings.tap();
			await expect(settings).toHaveAttribute("aria-expanded", "true");
			await settings.tap();
			await expect(settings).toHaveAttribute("aria-expanded", "false");
		}
		await page.getByTestId("import-notes").tap();
		await expect(page.getByRole("menuitem", { name: tr("Files"), exact: true })).toBeVisible();
		await expect(menu).toHaveAttribute("aria-expanded", "true");
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	});
}
