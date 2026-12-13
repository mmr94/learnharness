import { writeFileSync } from "node:fs";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures";
import { translateUi } from "./i18n";

/** Headless browsers do not show UIKit/Gboard. Keep the layout viewport tall
 * while reducing the visual viewport, as an overlay keyboard does. This is a
 * geometry regression, not evidence of a physical phone keyboard test. */
async function keyboardViewport(page: Page, height: number, offsetTop = 0) {
	await page.evaluate(({ height, offsetTop }) => {
		const viewport = window.visualViewport;
		if (!viewport) throw new Error("A visual viewport is required by this geometry test");
		Object.defineProperties(viewport, {
			height: { configurable: true, get: () => height },
			offsetTop: { configurable: true, get: () => offsetTop },
		});
		viewport.dispatchEvent(new Event("resize"));
		viewport.dispatchEvent(new Event("scroll"));
	}, { height, offsetTop });
}

async function reachable(target: Locator) {
	await target.scrollIntoViewIfNeeded();
	await expect(target).toBeVisible();
	await expect.poll(async () => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const viewport = window.visualViewport;
		const top = viewport?.offsetTop ?? 0;
		const bottom = top + (viewport?.height ?? innerHeight);
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		return {
			wide: box.width >= 43.5,
			tall: box.height >= 43.5,
			inside: box.left >= -0.5 && box.right <= innerWidth + 0.5 && box.top >= top - 0.5 && box.bottom <= bottom + 0.5,
			hit: hit !== null && (hit === element || element.contains(hit)),
		};
	})).toEqual({ wide: true, tall: true, inside: true, hit: true });
}

async function noPageOverflow(page: Page) {
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

async function evidence(page: Page, testInfo: TestInfo, name: string) {
	const geometryPath = testInfo.outputPath(`${name}-geometry.json`);
	writeFileSync(geometryPath, JSON.stringify(await page.evaluate(() => ({
			locale: document.documentElement.lang,
			theme: document.documentElement.classList.contains("light") ? "light" : "dark",
			layout: { width: innerWidth, height: innerHeight },
			visual: window.visualViewport && { width: visualViewport!.width, height: visualViewport!.height, top: visualViewport!.offsetTop },
			documentWidth: document.documentElement.scrollWidth,
			mobileHeight: document.documentElement.style.getPropertyValue("--lh-mobile-height"),
			focus: { tag: document.activeElement?.tagName, id: document.activeElement?.id, dialog: document.activeElement?.closest("[role=dialog]")?.getAttribute("aria-label") },
			surfaces: [...document.querySelectorAll("main")].map(element => ({
				box: element.getBoundingClientRect().toJSON(),
				scrollOwner: element.parentElement?.getBoundingClientRect().toJSON(),
			})),
			scrollers: [...document.querySelectorAll("div")].filter(element => element.clientHeight > 0 && element.scrollHeight > element.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)).map(element => ({
				box: element.getBoundingClientRect().toJSON(), scrollHeight: element.scrollHeight, scrollTop: element.scrollTop,
			})),
			forms: [...document.querySelectorAll("form")].map(element => ({
				frame: element.parentElement?.getBoundingClientRect().toJSON(),
				fields: [...element.querySelectorAll("input,textarea,button")].map(field => ({
					id: field.id, label: field.getAttribute("aria-label") || (field.tagName === "BUTTON" ? field.textContent : undefined), box: field.getBoundingClientRect().toJSON(),
				})),
			})),
			dialogs: [...document.querySelectorAll("[role=dialog]")].map(element => ({
				label: element.getAttribute("aria-label"),
				frame: element.querySelector("h2,h3")?.parentElement?.getBoundingClientRect().toJSON(),
			})),
			headers: [...document.querySelectorAll("header")].map(element => ({
				width: element.clientWidth, scrollWidth: element.scrollWidth,
				actions: [...element.querySelectorAll("a,button")].map(action => ({
					label: action.getAttribute("aria-label") || action.textContent,
					box: action.getBoundingClientRect().toJSON(),
				})),
			})),
		})), null, 2), { mode: 0o600 });
	await testInfo.attach(`${name}-geometry`, { path: geometryPath, contentType: "application/json" });
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(name, { path, contentType: "image/png" });
}

for (const locale of ["fr", "en"] as const) {
	const tr = (text: string, values?: Record<string, string | number>) => translateUi(text, locale, values);
	test.describe(`Practical sheets and quick review · ${locale}`, () => {
		test.beforeEach(async ({ context, qa }) => {
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
			const { settings } = await (await qa.request("/api/settings")).json() as { settings?: { appearance?: Record<string, unknown> } };
			await qa.request("/api/settings/appearance", { method: "PUT", body: { ...settings?.appearance, theme: locale === "fr" ? "default" : "ivory" } });
		});

		test("filters, long sheet, header actions and version history stay reachable", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}${qa.manifest.paths.library}`);
			const search = page.getByLabel(tr("Search practical sheets"), { exact: true });
			const options = page.getByTestId("study-options");
			const sheetLink = page.getByTestId("study-sheets-list").locator(`a[href^="${qa.manifest.paths.sheet}"]`);
			await expect(sheetLink).toBeInViewport({ ratio: 0.99 });
			const lessonLink = page.getByTestId("study-sheets-list").getByRole("link", { name: tr("Return to lesson"), exact: true });
			await reachable(lessonLink);
			const counter = page.getByText(tr("Showing {first}–{last} of {total}", { first: 1, last: 1, total: 1 }), { exact: true });
			await expect(counter).toBeVisible();
			await expect(page.getByRole("navigation", { name: tr("Practical sheet pages") })).toHaveCount(0);
			const lessonBox = await lessonLink.boundingBox();
			const counterBox = await counter.boundingBox();
			expect(counterBox!.y - (lessonBox!.y + lessonBox!.height)).toBeLessThan(32);
			await expect(page.getByLabel(tr("Lesson"), { exact: true })).toBeHidden();
			await reachable(options);
			await options.tap();
			const checkpoints = page.getByRole("button", { name: tr("Step checkpoints"), exact: true });
			await reachable(checkpoints);
			await checkpoints.tap();
			await expect(page.getByRole("heading", { name: tr("Step checkpoints"), exact: true })).toBeVisible();
			await expect(options).toHaveAttribute("aria-expanded", "false");
			await options.tap();
			await page.getByRole("button", { name: tr("Practical sheets"), exact: true }).tap();
			await expect(sheetLink).toBeVisible();
			await search.fill("no-such-mobile-qa-material");
			await expect(page.getByRole("heading", { name: tr("No matching material"), exact: true })).toBeVisible();
			const clear = page.getByRole("button", { name: tr("Clear search"), exact: true });
			await reachable(clear);
			await clear.tap();
			await expect(search).toBeFocused();
			await expect(search).toHaveValue("");
			await options.tap();
			await page.getByLabel(tr("Lesson"), { exact: true }).selectOption(qa.manifest.chatId);
			const archived = page.getByLabel(tr("Archived sheets"), { exact: true });
			await archived.check();
			await expect(page.getByRole("heading", { name: tr("No matching material"), exact: true })).toBeVisible();
			await archived.uncheck();
			await page.keyboard.press("Escape");
			await expect(options).toBeFocused();
			await expect(sheetLink).toBeVisible();
			await sheetLink.tap();
			await expect(page.getByTestId("study-sheet-content")).toBeVisible();
			await noPageOverflow(page);
			await evidence(page, testInfo, "sheet-header");
			const header = page.locator("header");
			await reachable(header.getByRole("link", { name: tr("Practical sheets"), exact: true }));
			await expect(header.getByRole("link", { name: tr("Quick review"), exact: true })).toHaveCount(0);
			await reachable(page.getByTestId("mobile-tabs").getByRole("link", { name: tr("Review"), exact: true }));
			const history = page.getByRole("button", { name: tr("Version history"), exact: true });
			await reachable(history);
			await history.tap();
			const version = page.locator("#study-sheet-history summary").first();
			await reachable(version);
			await version.tap();
			await expect(page.locator("#study-sheet-history").getByTestId("study-sheet-content").first()).toBeVisible();
			await noPageOverflow(page);
			await evidence(page, testInfo, "sheet-history");
			await header.getByRole("link", { name: tr("Practical sheets"), exact: true }).tap();
			await options.tap();
			await expect(page.getByLabel(tr("Lesson"), { exact: true })).toHaveValue(qa.manifest.chatId);
			await options.tap();
			await search.fill("tension");
			await keyboardViewport(page, Math.min(420, page.viewportSize()!.height));
			await evidence(page, testInfo, "library-keyboard");
			await expect.poll(() => search.evaluate(element => {
				const viewport = window.visualViewport!;
				let ancestor = element.parentElement;
				while (ancestor && !/^(auto|scroll)$/.test(getComputedStyle(ancestor).overflowY)) ancestor = ancestor.parentElement;
				if (!ancestor) throw new Error("The library needs a bounded content scroll owner");
				return ancestor.getBoundingClientRect().bottom - (viewport.offsetTop + viewport.height);
			})).toBeLessThanOrEqual(1);
			await options.tap();
			await reachable(page.getByRole("button", { name: tr("Configure automatic sheets"), exact: true }));
		});

		test("last editor field, nested discard and save work with a simulated keyboard", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}${qa.manifest.paths.sheet}`);
			await page.getByTestId("study-options").tap();
			await page.getByRole("button", { name: tr("Edit sheet"), exact: true }).tap();
			const editor = page.getByRole("dialog", { name: tr("Edit practical sheet"), exact: true });
			const pitfalls = editor.getByLabel(tr("Common pitfalls"), { exact: true });
			const draft = "QA mobile : conserver ce texte après la confirmation et la sauvegarde.";
			await pitfalls.fill(draft);
			await expect(pitfalls).toBeFocused();
			const viewportHeight = page.viewportSize()!.height;
			await keyboardViewport(page, Math.min(420, viewportHeight));
			const save = editor.getByRole("button", { name: tr("Save changes"), exact: true });
			await evidence(page, testInfo, "editor-keyboard");
			await reachable(pitfalls);
			await reachable(save);
			const cancel = editor.getByRole("button", { name: tr("Cancel"), exact: true });
			await reachable(cancel);
			// Observe the native focus at click time. A Safari tap may preserve
			// the field or leave body active; it does not force focus to buttons.
			const focusAtOpen = await cancel.evaluateHandle(button => {
				const record = { opener: null as Element | null, editor: button.closest("[role=dialog]") };
				button.addEventListener("click", () => { record.opener = document.activeElement; }, { capture: true, once: true });
				return record;
			});
			await cancel.tap();
			const confirmation = page.getByRole("dialog", { name: tr("Discard unsaved changes?"), exact: true });
			const keep = confirmation.getByRole("button", { name: tr("Keep editing"), exact: true });
			await expect(keep).toBeFocused();
			await reachable(keep);
			await reachable(confirmation.getByRole("button", { name: tr("Discard changes"), exact: true }));
			await evidence(page, testInfo, "editor-nested-confirmation");
			await keep.tap();
			await expect(confirmation).toHaveCount(0);
			await evidence(page, testInfo, "editor-return-focus");
			await testInfo.attach("native-tap-focus", { body: JSON.stringify(await focusAtOpen.evaluate(record => ({
				opener: { tag: record.opener?.tagName, id: record.opener?.id },
				restored: { tag: document.activeElement?.tagName, id: document.activeElement?.id },
			}))), contentType: "application/json" });
			await expect.poll(() => focusAtOpen.evaluate(record => {
				const opener = record.opener;
				const restored = document.activeElement;
				const eligible = opener instanceof HTMLElement && opener.isConnected && record.editor?.contains(opener) && !opener.matches(":disabled") && !opener.closest("[inert]");
				return eligible ? restored === opener : Boolean(record.editor?.contains(restored) && !restored?.closest("[inert]"));
			})).toBe(true);
			await focusAtOpen.dispose();
			await expect(pitfalls).toHaveValue(draft);
			await reachable(save);
			await evidence(page, testInfo, "editor-save-visible");
			await save.tap();
			await expect(editor).toHaveCount(0);
			await keyboardViewport(page, viewportHeight);
			await expect(page.getByRole("status").filter({ hasText: tr("Changes saved.") })).toBeVisible();
			await expect(page.getByTestId("study-sheet-content")).toContainText(draft);
			await noPageOverflow(page);
			await evidence(page, testInfo, "editor-saved");
		});

		test("nested discard actions stay inside the reduced viewport and return focus", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}${qa.manifest.paths.sheet}`);
			await page.getByTestId("study-options").tap();
			await page.getByRole("button", { name: tr("Edit sheet"), exact: true }).tap();
			const editor = page.getByRole("dialog", { name: tr("Edit practical sheet"), exact: true });
			const pitfalls = editor.getByLabel(tr("Common pitfalls"), { exact: true });
			const draft = "QA mobile : garder le brouillon après la fermeture d’une seule couche.";
			await pitfalls.fill(draft);
			const viewportHeight = page.viewportSize()!.height;
			await keyboardViewport(page, Math.min(420, viewportHeight));
			await pitfalls.press("Escape");
			const confirmation = page.getByRole("dialog", { name: tr("Discard unsaved changes?"), exact: true });
			const keep = confirmation.getByRole("button", { name: tr("Keep editing"), exact: true });
			await expect(keep).toBeFocused();
			await evidence(page, testInfo, "nested-discard-keyboard");
			await reachable(keep);
			await reachable(confirmation.getByRole("button", { name: tr("Discard changes"), exact: true }));
			await keep.tap();
			await expect(confirmation).toHaveCount(0);
			await expect(pitfalls).toHaveValue(draft);
			await expect(pitfalls).toBeFocused();
			await keyboardViewport(page, viewportHeight);
			await editor.getByRole("button", { name: tr("Cancel"), exact: true }).tap();
			await page.getByRole("button", { name: tr("Discard changes"), exact: true }).tap();
			await expect(editor).toHaveCount(0);
		});

		test("three minute review reveals, rates once, pauses and resumes with reachable controls", async ({ page, qa }, testInfo) => {
			const ratings: number[] = [];
			page.on("request", request => {
				if (request.method() !== "POST" || !/\/api\/study\/reviews\/[^/]+\/actions$/.test(new URL(request.url()).pathname)) return;
				const body = request.postDataJSON() as { action?: string; rating?: number };
				if (body.action === "rate" && body.rating) ratings.push(body.rating);
			});
			await page.goto(`${qa.origin}${qa.manifest.paths.review}`);
			await page.getByRole("radio", { name: tr("{minutes} minutes", { minutes: 3 }), exact: true }).check();
			const budgets = page.locator("label:has(input[name=review-budget])");
			await expect(budgets).toHaveCount(3);
			const boxes = await budgets.evaluateAll(labels => labels.map(label => label.getBoundingClientRect().toJSON()));
			for (const box of boxes) {
				expect(box.height).toBeGreaterThanOrEqual(43.5);
				expect(box.width).toBeGreaterThanOrEqual(43.5);
				expect(Math.abs(box.y - boxes[0]!.y)).toBeLessThan(1);
			}
			const start = page.getByRole("button", { name: tr("Start review"), exact: true });
			await expect(start).toBeEnabled();
			await expect(start).toBeInViewport({ ratio: 0.99 });
			await reachable(start);
			await start.tap();
			await expect(page.getByRole("article", { name: tr("Review card"), exact: true })).toBeVisible();
			await expect(page.getByRole("region", { name: tr("Answer"), exact: true })).toHaveCount(0);
			const reveal = page.getByRole("button", { name: new RegExp(`^${tr("Reveal answer")}`) });
			await reachable(reveal);
			await reveal.tap();
			await expect(page.getByRole("region", { name: tr("Answer"), exact: true })).toBeVisible();
			const good = page.getByRole("button", { name: tr("Good"), exact: true });
			await reachable(good);
			await evidence(page, testInfo, "review-revealed");
			await good.tap();
			await expect(page.getByText(tr("{count} reviewed", { count: 1 }), { exact: false })).toBeVisible();
			await keyboardViewport(page, Math.min(420, page.viewportSize()!.height));
			const pause = page.getByRole("button", { name: tr("Pause"), exact: true });
			await reachable(pause);
			await pause.tap();
			const resume = page.getByRole("button", { name: tr("Resume review"), exact: true });
			await reachable(resume);
			await evidence(page, testInfo, "review-paused");
			await resume.tap();
			await expect(pause).toBeVisible();
			await noPageOverflow(page);
			const finish = page.getByRole("button", { name: tr("End session"), exact: true });
			await reachable(finish);
			await finish.tap();
			await expect(page.getByRole("heading", { name: tr("Time well spent"), exact: true })).toBeVisible();
			await expect(page.getByText(tr("{count} reviewed", { count: 1 }), { exact: false })).toBeVisible();
			expect(ratings).toEqual([3]);
			await evidence(page, testInfo, "review-completed");
		});
	});
}
