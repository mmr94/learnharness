import type { Locator, Page, TestInfo } from "@playwright/test";
import { translateUi } from "./i18n";
import { test, expect } from "./fixtures";

async function reachable(target: Locator) {
	await target.scrollIntoViewIfNeeded();
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		return {
			wide: box.width >= 43.5,
			tall: box.height >= 43.5,
			inside: box.left >= -0.5 && box.right <= innerWidth + 0.5 && box.top >= -0.5 && box.bottom <= innerHeight + 0.5,
			hit: hit !== null && (hit === element || element.contains(hit)),
		};
	})).toEqual({ wide: true, tall: true, inside: true, hit: true });
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
	await testInfo.attach(`${name}-geometry`, {
		body: JSON.stringify(await page.evaluate(() => ({
			// This is Chromium's mobile emulation, not an Android OS keyboard
			// or an installed PWA. Native Appium evidence is kept separately.
			environment: "playwright-android-chromium-emulation",
			viewport: { width: innerWidth, height: innerHeight },
			visual: visualViewport && { width: visualViewport.width, height: visualViewport.height, scale: visualViewport.scale },
			documentWidth: document.documentElement.scrollWidth,
			dock: document.querySelector('[data-testid="question-dock"]')?.getBoundingClientRect().toJSON(),
		})), null, 2),
		contentType: "application/json",
	});
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(name, { path, contentType: "image/png" });
}

for (const locale of ["fr", "en"] as const) {
	test(`Android emulation preserves a six-line answer across rotation · ${locale}`, async ({ context, page, qa }, testInfo) => {
		test.skip(testInfo.project.name !== "android-chromium", "Android viewport rotation coverage; generic mobile scenarios run in every project.");
		await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		const submissions: string[] = [];
		page.on("request", request => {
			if (request.method() === "POST" && new URL(request.url()).pathname === "/api/chat") submissions.push(request.url());
		});
		await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
		const dock = page.getByTestId("question-dock");
		await expect(dock).toBeVisible();
		const answer = dock.getByRole("textbox", { name: translateUi("Type your answer…", locale), exact: true });
		const submit = dock.getByRole("button", { name: translateUi("Submit answer", locale), exact: true });
		const draft = [
			"Je choisis deux points du circuit.",
			"Je précise la référence de tension.",
			"La sonde rouge touche le premier point.",
			"La sonde noire touche le second point.",
			"J'indique la tension en volts.",
			"Inverser les sondes inverse le signe.",
		].join("\n");
		await answer.fill(draft);
		await expect(answer).toBeFocused();
		for (const [phase, viewport] of [
			["portrait", { width: 412, height: 839 }],
			["landscape", { width: 863, height: 360 }],
			["portrait-restored", { width: 412, height: 839 }],
		] as const) {
			await page.setViewportSize(viewport);
			await expect(answer).toHaveText(draft);
			await expect(answer).toBeFocused();
			await expect(submit).toBeEnabled();
			await reachable(submit);
			await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
			await capture(page, testInfo, `android-answer-${phase}`);
		}
		expect(submissions, "Viewport changes must not submit the learner's answer").toEqual([]);
	});

	test(`Android emulation keeps answer controls reachable in a short landscape viewport · ${locale}`, async ({ context, page, qa }, testInfo) => {
		test.skip(testInfo.project.name !== "android-chromium", "Android landscape geometry regression; native Gboard evidence is separate.");
		await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		const submissions: string[] = [];
		page.on("request", request => {
			if (request.method() === "POST" && new URL(request.url()).pathname === "/api/chat") submissions.push(request.url());
		});
		await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
		const dock = page.getByTestId("question-dock");
		await expect(dock).toBeVisible();
		const answer = dock.getByRole("textbox", { name: translateUi("Type your answer…", locale), exact: true });
		const draft = "Rotation QA : le brouillon doit rester accessible.";
		await answer.fill(draft);
		// Actual Chrome Android in the API 36 emulator exposes 863 × 122 px
		// when Gboard is open in landscape. Reproduce its available geometry
		// here without claiming that Playwright displays an Android keyboard.
		await page.setViewportSize({ width: 863, height: 122 });
		await expect(answer).toHaveText(draft);
		await expect(answer).toBeFocused();
		await answer.scrollIntoViewIfNeeded();
		await expect.poll(() => answer.evaluate(element => {
			const box = element.getBoundingClientRect();
			const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
			return hit !== null && (hit === element || element.contains(hit));
		})).toBe(true);
		await reachable(dock.getByRole("button", { name: translateUi("Submit answer", locale), exact: true }));
		await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
		await capture(page, testInfo, "android-short-landscape-answer");
		expect(submissions).toEqual([]);
	});
}
