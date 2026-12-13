import AxeBuilder from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";
import type { Result } from "axe-core";
import fs from "node:fs";
import { test, expect } from "./fixtures";
import { translateUi } from "./i18n";

type Finding = { state: string; rule: string; impact: Result["impact"]; targets: string[][] };

test.use({ video: "off" });

async function attachJson(testInfo: TestInfo, name: string, value: unknown) {
	const file = testInfo.outputPath(name + ".json");
	fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
	await testInfo.attach(name, { path: file, contentType: "application/json" });
}

/** Incomplete checks require human review and are never counted as passes
 * or confirmed violations. Keep their evidence separate from violations. */
async function audit(page: Page, testInfo: TestInfo, state: string, findings: Finding[]) {
	const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
	await attachJson(testInfo, state + "-axe-violations", result.violations);
	await attachJson(testInfo, state + "-axe-incomplete", result.incomplete);
	await attachJson(testInfo, state + "-axe-summary", {
			url: page.url(), testedRuleIds: result.passes.map(rule => rule.id),
			violations: result.violations.map(rule => ({ id: rule.id, impact: rule.impact, nodes: rule.nodes.length })),
			incomplete: result.incomplete.map(rule => ({ id: rule.id, impact: rule.impact, nodes: rule.nodes.length })),
			disabledControls: await page.locator(":disabled").count(),
	});
	findings.push(...result.violations.map(rule => ({ state, rule: rule.id, impact: rule.impact, targets: rule.nodes.map(node => node.target.map(String)) })));
}

for (const locale of ["fr", "en"] as const) {
	test("axe audits native mobile pages and open surfaces · " + locale, async ({ page, context, qa }, testInfo) => {
		test.setTimeout(120_000);
		const tr = (message: string) => translateUi(message, locale);
		const findings: Finding[] = [];
		await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		await qa.request("/api/settings/appearance", { method: "PUT", body: { theme: locale === "fr" ? "default" : "ivory" } });

		await page.goto(qa.origin);
		await expect(page.getByTestId("mobile-today")).toBeVisible();
		await expect(page.locator("[data-attachment-composer]")).toHaveCount(0);
		await audit(page, testInfo, "today", findings);
		await page.goto(qa.origin + "/?view=graph");
		await page.getByTestId("graph-composer-toggle").tap();
		await expect(page.locator("[data-attachment-composer] [contenteditable=true]")).toBeVisible();
		await expect(page.getByTestId("dictation-toggle")).toHaveAccessibleName(tr("Start dictation"));
		await expect(page.getByRole("button", { name: tr("Start session"), exact: true })).toBeHidden();
		await audit(page, testInfo, "graph-composer-empty-mic", findings);
		await page.goto(qa.origin);
		await expect(page.getByTestId("mobile-today")).toBeVisible();
		await page.getByRole("button", { name: tr("Open sidebar"), exact: true }).click();
		await expect(page.locator(".lh-mobile-navigation")).toBeVisible();
		await audit(page, testInfo, "navigation-open", findings);

		await page.goto(qa.origin + qa.manifest.paths.teach);
		await expect(page.getByTestId("reading-thinking-field").getByTestId("dictation-toggle")).toHaveAccessibleName(tr("Start dictation"));
		await expect(page.getByTestId("teach-check-reveal")).toBeVisible();
		await audit(page, testInfo, "reading-before-reveal", findings);
		await page.goto(qa.origin + qa.manifest.paths.source);
		await expect(page.locator("pre").first()).toBeAttached();
		const reveal = page.getByTestId("teach-check-reveal");
		if (await reveal.isVisible()) await reveal.click();
		await expect(page.getByTestId("question-dock")).toBeVisible();
		await audit(page, testInfo, "lesson-and-pending-question", findings);
		await page.getByTestId("mobile-chat-menu").tap();
		await expect(page.getByTestId("stats-model")).toBeVisible();
		await audit(page, testInfo, "mobile-chat-controls", findings);
		await page.getByTestId("stats-summary").click();
		await expect(page.getByTestId("stats-detail")).toBeVisible();
		await expect(page.getByTestId("stats-detail").locator("li")).toHaveCount(16);
		await audit(page, testInfo, "stats-open-16-turns", findings);
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("stats-bar")).toBeHidden();
		const side = page.getByTestId("side-conversation-button").first();
		await side.scrollIntoViewIfNeeded();
		await side.click();
		await page.getByTestId("side-thread-input").fill(Array.from({ length: 6 }, (_, index) => "Ligne " + (index + 1) + " — expliquer la mesure.").join("\n"));
		await expect(page.getByTestId("side-thread-popover")).toBeVisible();
		await audit(page, testInfo, "side-conversation-open-draft", findings);
		await page.getByRole("button", { name: tr("Close side conversation"), exact: true }).click();
		const draw = page.getByRole("button", { name: locale === "fr" ? /^Dessiner(?:\s|$)/ : /^Draw(?:\s|$)/ });
		if (await draw.isVisible()) await draw.click();
		else {
			await page.getByTestId("mobile-chat-menu").tap();
			await page.getByRole("menuitem", { name: locale === "fr" ? /^Dessiner(?:\s|$)/ : /^Draw(?:\s|$)/ }).click();
		}
		await expect(page.locator(".drawing-pad-paper")).toBeVisible();
		await audit(page, testInfo, "drawing-pad-open", findings);

		await page.goto(qa.origin + qa.manifest.paths.practice);
		const practiceDock = page.getByTestId("practice-dock");
		const thinking = practiceDock.getByTestId("practice-thinking-field").getByRole("textbox", { name: tr("Work here, think out loud."), exact: true });
		const submitThinking = practiceDock.getByTestId("practice-send");
		await expect(practiceDock).toHaveAttribute("data-problem", qa.manifest.problemCallId);
		await expect(thinking).toBeVisible();
		await expect(practiceDock.getByTestId("dictation-toggle")).toHaveAccessibleName(tr("Start dictation"));
		await expect(submitThinking).toBeHidden();
		await audit(page, testInfo, "practice-open-empty-mic", findings);
		await thinking.fill(Array.from({ length: 6 }, (_, index) => "Ligne " + (index + 1) + " — expliquer la mesure.").join("\n"));
		await expect(submitThinking).toBeVisible();
		await expect(submitThinking).toHaveAccessibleName(tr("Submit thinking"));
		await expect(submitThinking).toBeEnabled();
		// Inspect the second native dock without committing a trace or
		// asking even the local model fixture for a response.
		await audit(page, testInfo, "practice-open-six-line-draft", findings);

		await page.goto(qa.origin + qa.manifest.paths.sheet);
		await expect(page.getByTestId("study-sheet-content")).toBeVisible();
		await page.getByRole("button", { name: tr("Version history"), exact: true }).click();
		await expect(page.getByRole("button", { name: tr("Previous"), exact: true })).toBeDisabled();
		await audit(page, testInfo, "sheet-with-history", findings);

		await page.goto(qa.origin + qa.manifest.paths.review);
		await expect(page.getByRole("heading", { name: tr("Quick review"), exact: true })).toBeVisible();
		await audit(page, testInfo, "short-review-ready", findings);

		await page.goto(qa.origin + "/plugins/flashcards/library");
		await expect(page.locator(".fc-library")).toBeVisible();
		await audit(page, testInfo, "flashcards-library", findings);
		await page.getByRole("button", { name: locale === "fr" ? "Tout réviser" : "Review all", exact: true }).click();
		await expect(page.getByRole("region", { name: locale === "fr" ? "Révision des fiches" : "Flashcard review", exact: true })).toBeVisible();
		await audit(page, testInfo, "flashcards-review-open", findings);

		await attachJson(testInfo, "axe-findings-by-state", findings);
		expect(findings.filter(finding => finding.impact === "critical" || finding.impact === "serious"), "Confirmed serious/critical accessibility violations by surface").toEqual([]);
	});
}
