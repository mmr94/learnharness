import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { ShortReviewSession } from "../../src/core";
import { expect, test } from "./fixtures";
import { translateUi } from "./i18n";
import type { MobileQaRuntime } from "./types";

const quiz = {
	prompt: "Quelle est l’orientation du segment à gauche de Test ?",
	choices: ["Verticale", "Horizontale", "Oblique", "Aucun segment"],
	hint: "Compare les abscisses des deux extrémités.",
	diagram: { alt: "Un segment à gauche de Test, de (20, 10) à (20, 90).", height: 100, lines: [[20, 10, 20, 90]], labels: [[120, 50, "Test"]] },
	correctIndex: 0,
	explanation: "Les deux extrémités ont la même abscisse, donc le segment est vertical.",
};

async function seedReview(qa: MobileQaRuntime) {
	const call = async (operation: string, input: Record<string, string>) => {
		const response = await qa.request("/api/plugins/flashcards/call", {
			method: "POST", body: { operation, input: { ...input, requestId: randomUUID() } },
		});
		const { result } = await response.json();
		expect(result, operation).toBeDefined();
		return result;
	};
	const { deckId } = await call("create-deck", { name: "QA mobile — Géométrie" });
	const question = "Comment reconnaître un segment vertical à ses coordonnées ?";
	const answer = "Ses extrémités ont la même abscisse et des ordonnées différentes.";
	await call("create-card", { deckId, name: "Orientation d’un segment", question, answer });
	const key = createHash("sha256").update(JSON.stringify([question, answer])).digest("hex");
	const { profile } = JSON.parse(readFileSync(join(qa.artifactsDirectory, "manifest.json"), "utf8"));
	expect(profile).toBe(join(qa.artifactsDirectory, "profile"));
	writeFileSync(join(profile, "data", "study", "quiz-bank.json"), JSON.stringify({
		version: 1, cards: { [key]: quiz },
	}), { mode: 0o600, flag: "wx" });

	// Scope this session to the new deck so the fixture’s other cards cannot be drawn.
	const response = await qa.request("/api/study/reviews", {
		method: "POST", body: { requestId: randomUUID(), budgetMinutes: 3, scope: { deckIds: [deckId] } },
	});
	return await response.json() as ShortReviewSession;
}

async function noOverflow(page: Page) {
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
	await expect.poll(() => page.getByTestId("review-quiz").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
}

for (const { locale, selected, verdict } of [
	{ locale: "fr", selected: "Horizontale", verdict: "Not quite." },
	{ locale: "en", selected: "Verticale", verdict: "Correct!" },
] as const) {
	test(`Quick review · ${locale} · one tap corrects the quiz, only explicit recall ratings update FSRS`, async ({ page, context, qa }) => {
		await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		const button = (label: string) => page.getByRole("button", { name: translateUi(label, locale), exact: true });
		const { id, preparingQuizzes } = await seedReview(qa);
		const route = `/api/study/reviews/${id}`;
		const session = async () => await (await qa.request(route)).json() as ShortReviewSession;
		const reveals: number[] = [];
		const ratings: number[] = [];
		page.on("request", request => {
			if (request.method() !== "POST" || new URL(request.url()).pathname !== route + "/actions") return;
			const body = request.postDataJSON();
			if (body.action === "reveal") reveals.push(body.choice);
			if (body.action === "rate") ratings.push(body.rating);
		});
		await page.goto(`/review?session=${id}`);
		// Prepared sessions poll "next" themselves, even for an empty automatic batch.
		if (!preparingQuizzes) await button("Next card").tap();
		const card = page.getByTestId("review-quiz");
		const choices = card.getByTestId("review-choice");
		const feedback = card.getByTestId("review-feedback");
		await expect(card).toContainText(quiz.prompt);
		await expect(choices).toHaveCount(quiz.choices.length);
		const initial = (await session()).current!.quiz!;
		expect(initial).not.toHaveProperty("correctIndex");
		expect(initial).not.toHaveProperty("explanation");
		expect([...initial.choices].sort()).toEqual([...quiz.choices].sort());
		await expect(choices).toContainText(initial.choices);
		await expect(card.getByText(quiz.hint)).toBeHidden();
		await card.getByTestId("review-hint").tap();
		await expect(card.getByText(quiz.hint)).toBeVisible();
		await noOverflow(page);

		const figure = page.getByTestId("review-figure");
		await expect(figure).toHaveAccessibleName(translateUi("Expand diagram", locale));
		await figure.tap();
		const dialog = page.getByRole("dialog", { name: translateUi("Figure", locale) });
		const image = dialog.getByRole("img", { name: quiz.diagram.alt });
		await expect(image).toBeVisible();
		const width = () => image.evaluate(el => el.getBoundingClientRect().width);
		const originalWidth = await width();
		await button("Zoom in").tap();
		await expect.poll(width).toBeGreaterThan(originalWidth);
		await button("Zoom out").tap();
		await expect.poll(width).toBeCloseTo(originalWidth, 0);
		await dialog.getByRole("button", { name: translateUi("Close", locale), exact: true }).tap();
		await expect(dialog).toBeHidden();
		await expect(feedback).toBeHidden();
		await expect(button("Hard")).toBeHidden();
		expect(reveals).toEqual([]);

		const choice = choices.filter({ hasText: selected });
		await choice.tap();
		await expect(feedback).toBeVisible();
		await expect(feedback).toContainText(translateUi(verdict, locale));
		await expect(feedback).toContainText(quiz.explanation);
		await expect(choice).toHaveAttribute("aria-pressed", "true");
		await expect(choices.filter({ hasText: quiz.choices[quiz.correctIndex]! })).toContainText(translateUi("Correct answer", locale));
		for (const option of await choices.all()) await expect(option).toBeDisabled();
		await noOverflow(page);
		expect(reveals).toEqual([initial.choices.indexOf(selected)]);
		expect(ratings).toEqual([]);

		await button("Pause").tap();
		await expect(button("Resume review")).toBeVisible();
		await page.reload();
		await button("Resume review").tap();
		await expect(feedback).toContainText(quiz.explanation);
		await expect(choices).toContainText(initial.choices);
		await expect(choice).toHaveAttribute("aria-pressed", "true");
		await noOverflow(page);
		expect((await session()).counts.reviewed).toBe(0);
		expect(ratings).toEqual([]);
		await button("Hard").tap();
		await expect(page.getByRole("heading", { name: translateUi("Time well spent", locale) })).toBeVisible();
		expect((await session()).counts).toMatchObject({ reviewed: 1, hard: 1 });
		expect(ratings).toEqual([2]);
	});
}
