import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import type { CoachAttempt, CoachExercise, CoachFeedback } from "../../src/core/coach";
import { buildCoachPlan } from "../../src/core/coach-plan";
import type { StudyConceptPage } from "../../src/core/study-http";
import { expect, test } from "./fixtures";
import { translateUi } from "./i18n";

// Touch the current viewport directly. Locator.tap() would scroll before acting.
async function touch(target: Locator) {
	await expect(target).toBeEnabled();
	await expect(target).toBeInViewport({ ratio: 0.99 });
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
	})).toBe(true);
	const box = await target.boundingBox();
	if (!box) throw new Error("Missing touch target");
	await target.page().touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

for (const locale of ["fr", "en"] as const) {
	test(`Mobile coach · ${locale} · assisted quiz and independent written answer`, async ({ page, context, qa }, testInfo) => {
		const tr = (message: string) => translateUi(message, locale);
		await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		await page.setViewportSize({ width: 375, height: 568 });
		const now = Date.now();
		const quiz: CoachExercise = {
			id: randomUUID(), cardId: "sum", notion: "Addition", kind: "quiz", createdAt: now,
			prompt: "2 + 3 = ?", choices: ["4", "5", "6"], hint: "2 + 2 + 1", solution: "5", explanation: "4 + 1 = 5",
		};
		const written: CoachExercise = {
			id: randomUUID(), cardId: "product", notion: "Multiplication", kind: "open", createdAt: now,
			prompt: "3 × 4 = ?", hint: "4 + 4 + 4", solution: "12", explanation: "8 + 4 = 12",
		};
		const exercises = [quiz, written];
		const attempts: CoachAttempt[] = [];
		const submissions: unknown[] = [];
		const nextLesson = "Division";
		await page.route(qa.origin + "/api/study/notions?offset=0&limit=20", async route => {
			if (route.request().method() !== "GET") return route.fallback();
			// Different display names ensure that progress follows the card ID.
			const concepts: StudyConceptPage = {
				items: exercises.map(task => ({
					kind: "automatic", id: task.cardId, name: task.notion + " · " + task.prompt,
					question: task.prompt, answer: task.solution, source: { chatId: qa.manifest.chatId, messageId: task.id },
				})),
				total: exercises.length, offset: 0, limit: 20, pending: 0, failed: 0, cardsUnavailable: false,
			};
			await route.fulfill({ json: concepts });
		});
		await page.route(qa.origin + "/api/study/coach", async route => {
			if (route.request().method() !== "GET") return route.fallback();
			const plan = buildCoachPlan({
				cards: exercises.map(task => ({
					id: task.cardId, notion: task.notion, question: task.prompt, answer: task.solution,
					chatId: qa.manifest.chatId, messageId: task.id, recordedAt: now, error: task === quiz ? "4" : undefined,
				})),
				exercises, attempts, now: Date.now(), due: 2, newAvailable: 1, preparing: false, nextLesson,
			});
			await route.fulfill({ json: plan });
		});
		await page.route(qa.origin + "/api/study/coach/answer", async route => {
			if (route.request().method() !== "POST") return route.fallback();
			const input = route.request().postDataJSON();
			submissions.push(input);
			const task = exercises.find(exercise => exercise.id === input.exerciseId);
			if (!task) return route.fulfill({ status: 400 });
			const attempt: CoachAttempt = {
				exerciseId: task.id, cardId: task.cardId, at: Date.now(), assisted: input.assisted,
				result: input.answer === task.solution ? "correct" : "incorrect",
			};
			attempts.push(attempt);
			const feedback: CoachFeedback = { attempt, solution: task.solution, explanation: task.explanation,
				feedback: task === quiz ? "5 = 3 + 2" : "12 = 3 × 4" };
			await route.fulfill({ json: feedback });
		});
		const capture = async (name: string) => {
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
			await testInfo.attach(name, { body: await page.screenshot(), contentType: "image/png" });
		};
		const id = (name: string) => page.getByTestId(name);
		await page.goto("/");
		await expect(id("today-plan")).toContainText(nextLesson);
		await expect(id("today-plan")).toContainText(translateUi("About {minutes} min", locale, { minutes: 6 }));
		await expect(id("today-plan")).toContainText("Addition · Multiplication");
		await expect(id("today-start")).toHaveAccessibleName(tr("Start my session"));
		await expect(id("today-start")).toBeInViewport({ ratio: 1 });
		await expect.poll(() => id("today-start").evaluate(link => link.getBoundingClientRect().height)).toBeGreaterThanOrEqual(43.5);
		await capture("today");
		await touch(id("today-start"));
		await expect(page).toHaveURL(qa.origin + "/coach");
		await expect(page.getByRole("heading", { name: tr("Daily session"), level: 1 })).toBeVisible();
		const task = id("coach-task");
		await expect(task).toContainText(quiz.prompt);
		await expect(id("coach-submit")).toBeDisabled();
		await expect(task).not.toContainText(quiz.hint);
		await touch(id("coach-hint"));
		await expect(task).toContainText(quiz.hint);
		await capture("hint");
		await touch(task.getByRole("radio", { name: "5" }));
		await touch(id("coach-submit"));
		await expect(id("coach-feedback")).toContainText(quiz.explanation);
		await expect(id("coach-feedback")).toContainText(tr("Correct answer"));
		await expect(id("coach-feedback")).toContainText(tr("With a hint"));
		await capture("quiz-feedback");
		await touch(id("coach-next"));
		await expect(task).toContainText(written.prompt);
		await expect(id("coach-feedback")).toBeHidden();
		const answer = task.getByRole("textbox", { name: tr("Your answer") });
		await touch(answer);
		await page.keyboard.insertText("10");
		const reminderClick = () => page.evaluate(() => {
			navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: "coach-reminder" }));
		});
		await reminderClick();
		await expect(answer).toHaveValue("10");
		await capture("written");
		await touch(id("coach-submit"));
		await expect(id("coach-feedback")).toContainText(written.explanation);
		await expect(id("coach-feedback")).toContainText(tr("Answer to revisit"));
		await expect(id("coach-feedback")).not.toContainText(tr("With a hint"));
		await capture("correction");
		await touch(id("coach-next"));
		await expect(id("coach-complete")).toBeVisible();
		await expect(id("coach-complete").getByRole("listitem")).toHaveCount(2);
		expect(submissions).toEqual([
			{ exerciseId: quiz.id, answer: "5", assisted: true },
			{ exerciseId: written.id, answer: "10", assisted: false },
		]);
		await capture("complete");
		await reminderClick();
		await expect(id("coach-complete")).toBeHidden();
		await expect(page.getByText(tr("No exercises are ready yet. Continue a lesson or review your cards."))).toBeVisible();
		const tab = (label: string) => id("mobile-tabs").getByRole("link", { name: tr(label), exact: true });
		await touch(tab("Concepts"));
		await expect(page).toHaveURL(qa.origin + "/notions");
		await expect(page.locator('summary[data-level="developing"]').filter({ hasText: quiz.notion })).toContainText(tr("Developing"));
		await expect(page.locator('summary[data-level="fragile"]').filter({ hasText: written.notion })).toContainText(tr("Needs practice"));
		await capture("levels");
		await touch(tab("Today"));
		await expect(id("mobile-today")).toBeVisible();
		await expect(id("today-plan")).toContainText(nextLesson);
		await expect(id("today-start")).toBeHidden();
	});
}
