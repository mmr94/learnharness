import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";
import { translateUi } from "./i18n";

// Locator.tap() can silently scroll a control into reach before tapping it.
async function withinReach(target: Locator) {
	await expect(target).toBeVisible();
	await expect(target).toBeEnabled();
	await expect(target).toBeInViewport({ ratio: 0.99 });
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		return box.width >= 43.5 && box.height >= 43.5 && element.contains(hit);
	})).toBe(true);
}

async function tapInPlace(target: Locator) {
	await withinReach(target);
	const box = await target.boundingBox();
	if (!box) throw new Error("Touch target disappeared");
	await target.page().touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

for (const locale of ["fr", "en"] as const) {
	const tr = (message: string) => translateUi(message, locale);
	test.describe(`Mobile Today · ${locale}`, () => {
		test.beforeEach(async ({ context, page, qa }) => {
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
			await page.setViewportSize({ width: page.viewportSize()!.width, height: 568 });
			await page.goto("/");
			await expect(page.getByRole("heading", { name: tr("Today"), level: 1, exact: true })).toBeVisible();
		});

		test("Today has no composer and keeps the learner’s scroll position as the viewport changes", async ({ page }) => {
			const today = page.getByTestId("mobile-today");
			const pane = today.locator("..");
			await expect(today.getByTestId("today-plan")).toBeVisible();
			await expect(page.locator("[data-attachment-composer], [data-testid=home-mode-switch]")).toHaveCount(0);
			await expect(page.locator("a[href='/chat/new']")).toHaveCount(0);
			const resize = (height: number) => page.evaluate(height => {
				const viewport = window.visualViewport!;
				Object.defineProperty(viewport, "height", { configurable: true, value: height });
				viewport.dispatchEvent(new Event("resize"));
			}, height);
			await resize(240);
			await expect.poll(() => pane.evaluate(el => el.clientHeight)).toBeLessThanOrEqual(240);
			await pane.evaluate(el => el.scrollTop = 42);
			await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBe(42);
			await resize(220);
			await expect.poll(() => pane.evaluate(el => el.clientHeight)).toBeLessThanOrEqual(220);
			expect(await pane.evaluate(el => el.scrollTop)).toBe(42);
			const shortHeight = await pane.evaluate(el => el.clientHeight);
			await pane.evaluate(el => {
				el.dispatchEvent(new Event("touchmove", { bubbles: true }));
				el.scrollTop = 0;
			});
			await resize(240);
			await expect.poll(() => pane.evaluate(el => el.clientHeight)).toBeGreaterThan(shortHeight);
			expect(await pane.evaluate(el => el.scrollTop)).toBe(0);
		});

		test("a new learner starts from Learn and the creation menu", async ({ page }) => {
			await page.route("**/api/chats", route => route.fulfill({ json: { chats: [] } }));
			await page.reload();
			const today = page.getByTestId("mobile-today");
			await expect(today).toContainText(tr("To start a course, tap Learn, then +."));
			await expect(today.locator("a[href^='/chat/']")).toHaveCount(0);
			await tapInPlace(page.getByTestId("mobile-tabs").getByRole("link", { name: tr("Learn"), exact: true }));
			await tapInPlace(page.getByTestId("mobile-course-create"));
			await tapInPlace(page.getByTestId("new-session"));
			await expect(page).toHaveURL(url => url.pathname === "/chat/new");
			await expect(page.getByTestId("composer")).toBeVisible();
		});

		test("starts a three-minute review and keeps reveal and all ratings in reach", async ({ page }) => {
			const budgets: number[] = [];
			page.on("request", request => {
				if (request.method() === "POST" && new URL(request.url()).pathname === "/api/study/reviews") {
					budgets.push(request.postDataJSON().budgetMinutes);
				}
			});
			const review = page.getByRole("link", { name: tr("Review for 3 min"), exact: true });
			await expect(page.getByTestId("today-plan")).toBeVisible();
			await expect(review).toHaveAttribute("href", "/review?minutes=3");
			await tapInPlace(review);
			await expect(page).toHaveURL(url => url.pathname === "/review" && !!url.searchParams.get("session"));
			const answer = page.getByRole("region", { name: tr("Answer"), exact: true });
			await expect(answer).toHaveCount(0);
			const button = (label: string) => page.getByRole("button", { name: tr(label), exact: true });
			await tapInPlace(button("Reveal answer"));
			await expect(answer).toBeVisible();
			for (const label of ["Again", "Hard", "Easy"]) await withinReach(button(label));
			await tapInPlace(button("Good"));
			await expect(page.getByText(translateUi("{count} reviewed", locale, { count: 1 }))).toBeVisible();
			await withinReach(button("Reveal answer"));
			expect(budgets).toEqual([3]);
		});

		test("returns to Today from the knowledge graph on the same path", async ({ page }) => {
			await page.goto("/?view=graph");
			const today = page.getByTestId("mobile-tabs").getByRole("link", { name: tr("Today"), exact: true });
			await expect(page.getByTestId("mobile-today")).toBeHidden();
			await tapInPlace(today);
			await expect(page).toHaveURL(url => url.pathname === "/" && !url.search);
			await expect(page.getByTestId("mobile-today")).toBeVisible();
		});

		test("opens concepts and resumes the lesson with messages", async ({ page, qa }) => {
			const tab = (label: string) => page.getByTestId("mobile-tabs").getByRole("link", { name: tr(label), exact: true });
			await tapInPlace(tab("Concepts"));
			await expect(page).toHaveURL(`${qa.origin}/notions`);
			await expect(page.getByRole("heading", { name: tr("Concepts"), level: 1, exact: true })).toBeVisible();
			await tapInPlace(tab("Today"));
			await expect(page.getByTestId("today-plan")).toBeVisible();
			await tapInPlace(page.getByRole("link", { name: tr("Resume my lesson"), exact: true }));
			await expect(page).toHaveURL(qa.origin + qa.manifest.paths.source);
			await expect(page.getByRole("log")).toContainText("Une tension représente une différence de potentiel");
		});
	});
}
