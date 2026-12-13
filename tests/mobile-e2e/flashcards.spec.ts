import { randomUUID } from "node:crypto";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { MobileQaRuntime } from "./types";

const labels = {
	fr: {
		search: "Rechercher des fiches", noResults: "Aucune fiche correspondante.",
		create: "Créer", fromFile: "Générer à partir d’un fichier…", newToday: "Nouvelles aujourd’hui",
		createDeck: "Créer un paquet", reviewAll: "Tout réviser", practiceAll: "Tout entraîner",
		reviewSelected: "Réviser la sélection", reveal: "Afficher la réponse", good: /^Bien ·/,
		close: "Fermer", deckName: "Nom du paquet", review: "Révision des fiches",
		oneSelected: "1 sélectionné", noneSelected: "0 sélectionné",
	},
	en: {
		search: "Search flashcards", noResults: "No matching flashcards.",
		create: "Create", fromFile: "Generate from file…", newToday: "New today",
		createDeck: "Create deck", reviewAll: "Review all", practiceAll: "Practice all",
		reviewSelected: "Review selected", reveal: "Reveal answer", good: /^Good ·/,
		close: "Close", deckName: "Deck name", review: "Flashcard review",
		oneSelected: "1 selected", noneSelected: "0 selected",
	},
};

async function call<Result>(qa: MobileQaRuntime, operation: string, input: unknown): Promise<Result> {
	const response = await qa.request("/api/plugins/flashcards/call", { method: "POST", body: { operation, input } });
	const payload = await response.json() as { result?: Result };
	expect(payload.result, `${operation} returns its native result`).toBeDefined();
	return payload.result!;
}

async function seedCard(qa: MobileQaRuntime) {
	const marker = `MobileQA-${randomUUID()}`;
	const deckName = `${marker} — Mesures électriques, diagnostic méthodique et vérification du branchement des instruments`;
	const propositionName = `${marker} — Expliquer la différence de potentiel entre deux points avant de choisir le branchement du voltmètre`;
	const question = `${marker} : comment vérifier, avec un raisonnement explicite, le branchement d’un voltmètre entre deux points du circuit ?`;
	const answer = [
		"Brancher le voltmètre en parallèle entre les deux points dont on compare le potentiel.",
		...Array.from({ length: 6 }, (_, index) => `Étape ${index + 1} : identifier les points, vérifier le calibre, expliquer la mesure et conserver les unités avant de conclure.`),
		"```c\nconst char *measurement_path = \"/synthetic/mobile/measurements/" + "voltage_reference_".repeat(10) + "\";\n```",
		"Fin de la réponse synthétique : vérifier le signe et les unités.",
	].join("\n\n");
	const deck = await call<{ deckId: string }>(qa, "create-deck", { name: deckName, requestId: randomUUID() });
	const card = await call<{ propositionId: string; cueId: string }>(qa, "create-card", {
		deckId: deck.deckId, name: propositionName, question, answer, requestId: randomUUID(),
	});
	await call(qa, "create-cue", {
		propositionId: card.propositionId,
		question: `${marker} : pourquoi faut-il conserver le signe de la tension et son unité pendant le diagnostic ?`,
		answer: "Le signe indique l’ordre des points comparés ; l’unité reste le volt.", requestId: randomUUID(),
	});
	return { ...deck, ...card, marker, deckName, propositionName, question, answer };
}

async function noPageOverflow(page: Page) {
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

async function reachable(page: Page, target: Locator) {
	await target.scrollIntoViewIfNeeded();
	await expect(target).toBeVisible();
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		const coarse = matchMedia("(pointer: coarse)").matches;
		return {
			inside: box.left >= -0.5 && box.right <= innerWidth + 0.5 && box.top >= -0.5 && box.bottom <= innerHeight + 0.5,
			hit: hit !== null && (hit === element || element.contains(hit)),
			target: !coarse || (box.width >= 43.5 && box.height >= 43.5),
		};
	})).toEqual({ inside: true, hit: true, target: true });
	await noPageOverflow(page);
}

async function activate(page: Page, target: Locator) {
	if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) await target.tap();
	else await target.click();
}

async function evidence(page: Page, testInfo: TestInfo, name: string) {
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(name, { path, contentType: "image/png" });
	await testInfo.attach(`${name}-geometry`, {
		body: JSON.stringify(await page.evaluate(() => ({
			viewport: { width: innerWidth, height: innerHeight }, documentWidth: document.documentElement.scrollWidth,
			tree: [...document.querySelectorAll<HTMLElement>(".fc-tree-viewport")].map(element => ({
				width: element.clientWidth, scrollWidth: element.scrollWidth, scrollLeft: element.scrollLeft,
			})),
			controls: [...document.querySelectorAll<HTMLElement>(".fc-root .fc-button button,.fc-root button.fc-tree-label")].map(element => ({
				name: element.getAttribute("aria-label") || element.textContent, box: element.getBoundingClientRect().toJSON(),
			})),
		})), null, 2), contentType: "application/json",
	});
}

for (const locale of ["fr", "en"] as const) {
	const text = labels[locale];
	test.describe(`Flashcards in the native host · ${locale}`, () => {
		test.beforeEach(async ({ context, qa }) => {
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		});

		test("search, all three tree levels and long names remain usable without widening the page", async ({ page, qa }, testInfo) => {
			const card = await seedCard(qa);
			await page.goto(`${qa.origin}/plugins/flashcards/library`);
			const library = page.locator(".fc-library");
			await expect(library).toBeVisible();
			const title = page.locator("[data-plugin-chrome-title]");
			await expect(title).toHaveText(locale === "fr" ? "Fiches de révision" : "Flashcards");
			await expect(title).toHaveCSS("white-space", "normal");
			await expect.poll(() => title.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
			for (const link of await page.getByTestId("mobile-tabs").getByRole("link").all()) await reachable(page, link);
			for (const label of [text.reviewAll, text.practiceAll]) {
				await reachable(page, library.getByRole("button", { name: label, exact: true }));
			}
			const create = library.getByRole("button", { name: text.create, exact: true });
			await reachable(page, create);
			await expect(create).toHaveAttribute("aria-expanded", "false");
			await activate(page, create);
			for (const label of [text.createDeck, text.fromFile]) {
				await reachable(page, library.getByRole("button", { name: label, exact: true }));
			}
			await activate(page, create);
			await expect(library.locator(".fc-toolbar")).toBeHidden();
			const search = library.getByRole("searchbox", { name: text.search, exact: true });
			await reachable(page, search);
			await search.fill("no-such-synthetic-flashcard");
			await expect(library.getByText(text.noResults, { exact: true })).toBeVisible();
			await search.fill(card.marker);
			const rows = library.locator("[data-plugin-tree-row]");
			await expect(rows).toHaveCount(4);
			await expect(library.locator("[data-plugin-tree-column], [data-plugin-tree-cell]")).toHaveCount(0);
			const deckRow = library.locator(`[data-plugin-tree-row="deck:${card.deckId}"]`);
			const proposition = library.locator(`[data-plugin-tree-row="deck:${card.deckId}:p:${card.propositionId}"]`);
			const cue = library.locator(`[data-plugin-tree-row="deck:${card.deckId}:p:${card.propositionId}:cue:${card.cueId}"]`);
			const checkbox = cue.getByRole("checkbox");
			await checkbox.evaluate(element => {
				element.dataset.mobileQaChanges = "0";
				element.addEventListener("change", () => {
					element.dataset.mobileQaChanges = String(Number(element.dataset.mobileQaChanges) + 1);
				});
			});
			if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
				const target = checkbox.locator("..");
				await expect(target).toHaveJSProperty("tagName", "LABEL");
				await reachable(page, target);
				const glyph = await checkbox.boundingBox();
				const padding = await target.boundingBox();
				expect(glyph).not.toBeNull();
				expect(padding).not.toBeNull();
				expect(glyph!.width).toBeCloseTo(14, 0);
				expect(glyph!.height).toBeCloseTo(14, 0);
				const point = { x: padding!.x + 2, y: padding!.y + padding!.height / 2 };
				expect(point.x).toBeLessThan(glyph!.x);
				await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, point)).toBe("LABEL");
				await page.touchscreen.tap(point.x, point.y);
			} else await checkbox.check();
			await expect(checkbox).toBeChecked();
			await expect(checkbox).toHaveAttribute("data-mobile-qa-changes", "1");
			const selected = library.locator(".fc-selection-summary > .fc-muted");
			await expect(selected).toHaveText(text.oneSelected);
			await cue.focus();
			await cue.press("Space");
			await expect(checkbox).not.toBeChecked();
			await expect(checkbox).toHaveAttribute("data-mobile-qa-changes", "2");
			await expect(selected).toHaveText(text.noneSelected);
			await expect(cue).toBeFocused();
			for (const row of [deckRow, proposition, cue]) {
				const label = row.locator(".fc-tree-label");
				await expect(label).toBeVisible();
				if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
					await expect(label).toHaveCSS("white-space", "normal");
					await expect.poll(() => label.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(192);
					await expect.poll(() => label.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
				}
			}
			// The native tree is not virtualized: wrapped row content must not overlap its next sibling.
			await expect.poll(() => rows.evaluateAll(elements => elements.every((element, index) => {
				if (index === 0) return true;
				const previous = elements[index - 1];
				return previous !== undefined && element.getBoundingClientRect().top >= previous.getBoundingClientRect().bottom - 0.5;
			}))).toBe(true);
			const viewport = library.locator(".fc-tree-viewport");
			await expect.poll(() => viewport.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
			const counts = deckRow.locator(".fc-tree-metadata");
			await expect(counts).toBeVisible();
			await expect(counts).toContainText(text.newToday);
			await expect(counts).toContainText(/\d+\/\d+/);
			for (const button of await deckRow.locator(".fc-button button").all()) await reachable(page, button);
			const icons = deckRow.locator(".fc-tree-more button svg");
			await expect(icons).toHaveCount(2);
			for (const icon of await icons.all()) await expect(icon).toHaveCSS("width", "20px");
			await noPageOverflow(page);
			await reachable(page, cue.getByRole("button", { name: card.question, exact: true }));
			await evidence(page, testInfo, "flashcards-long-tree");
			await activate(page, cue.getByRole("button", { name: card.question, exact: true }));
			const preview = page.getByRole("dialog", { name: card.propositionName, exact: true });
			await expect(preview).toBeVisible();
			await expect(preview.locator(".fc-answer")).toContainText("Fin de la réponse synthétique");
			await expect(preview.getByTestId("md-code").locator("code")).toContainText("measurement_path");
			await noPageOverflow(page);
			await preview.getByRole("button", { name: text.close, exact: true }).click();
			await expect(preview).toHaveCount(0);
			await expect(search).toHaveValue(card.marker);
			await reachable(page, deckRow.getByRole("button", { name: card.deckName, exact: true }));
			await deckRow.getByRole("button", { name: card.deckName, exact: true }).click();
			const name = library.getByRole("textbox", { name: text.deckName, exact: true });
			await expect(name).toBeFocused();
			await name.fill("A discarded synthetic rename");
			await name.press("Escape");
			await expect(name).toHaveCount(0);
			await expect(deckRow.locator(".fc-tree-label")).toHaveText(card.deckName);
			await noPageOverflow(page);
		});

		test("long review answer can be revealed, closed, reopened and rated exactly once", async ({ page, qa }, testInfo) => {
			const card = await seedCard(qa);
			const ratings: number[] = [];
			page.on("request", request => {
				if (request.method() !== "POST" || new URL(request.url()).pathname !== "/api/plugins/flashcards/call") return;
				const body = request.postDataJSON() as { operation?: string; input?: { rating?: number } };
				if (body.operation === "rate-review" && body.input?.rating) ratings.push(body.input.rating);
			});
			await page.goto(`${qa.origin}/plugins/flashcards/library`);
			const library = page.locator(".fc-library");
			await library.getByRole("searchbox", { name: text.search, exact: true }).fill(card.marker);
			const cue = library.locator(`[data-plugin-tree-row="deck:${card.deckId}:p:${card.propositionId}:cue:${card.cueId}"]`);
			await cue.getByRole("checkbox").check();
			const start = library.getByRole("button", { name: text.reviewSelected, exact: true });
			await reachable(page, start);
			await activate(page, start);
			const surface = page.getByRole("region", { name: text.review, exact: true });
			const reveal = surface.getByRole("button", { name: text.reveal, exact: true });
			await reachable(page, reveal);
			await expect(surface.locator(".fc-answer")).toBeEmpty();
			await activate(page, reveal);
			await expect(surface.locator(".fc-answer")).toContainText("Fin de la réponse synthétique");
			const code = surface.getByTestId("md-code").locator("code");
			await expect(code).toContainText("measurement_path");
			// WebKit cannot reliably scroll this inline <code> (clientHeight is zero).
			// Scroll its block, then require painted code to intersect the viewport.
			await surface.getByTestId("md-code").scrollIntoViewIfNeeded();
			await expect(code).toBeVisible();
			await expect(code).toBeInViewport();
			const codeScroll = surface.getByTestId("md-code").locator('[data-streamdown="code-block-body"]');
			await expect.poll(() => codeScroll.evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);
			await codeScroll.evaluate(element => { element.scrollLeft = element.scrollWidth - element.clientWidth; });
			await expect.poll(() => codeScroll.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
			await codeScroll.evaluate(element => { element.scrollLeft = 0; });
			await noPageOverflow(page);
			await evidence(page, testInfo, "flashcards-code");
			const good = surface.getByRole("button", { name: text.good });
			await reachable(page, good);
			await evidence(page, testInfo, "flashcards-long-answer");
			await surface.getByRole("button", { name: text.close, exact: true }).click();
			await expect(surface).toHaveCount(0);
			expect(ratings).toEqual([]);
			await expect(library.getByRole("searchbox", { name: text.search, exact: true })).toHaveValue(card.marker);
			await reachable(page, start);
			await activate(page, start);
			await reachable(page, reveal);
			await expect(surface.locator(".fc-answer")).toBeEmpty();
			await activate(page, reveal);
			await reachable(page, good);
			await activate(page, good);
			await expect.poll(() => ratings).toEqual([3]);
			await expect(good).toHaveCount(0);
			await noPageOverflow(page);
			await evidence(page, testInfo, "flashcards-rated");
		});
	});
}
