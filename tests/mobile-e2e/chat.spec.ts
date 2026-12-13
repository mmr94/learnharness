import type { Locator, Page, TestInfo } from "@playwright/test";
import { translateUi } from "./i18n";
import { test, expect } from "./fixtures";

const longDraft = Array.from({ length: 6 }, (_, index) => `Ligne ${index + 1} — expliquer le résultat de cette mesure.`).join("\n");

/** A geometry regression only: this does not display a UIKit/Gboard keyboard. */
async function keyboardViewport(page: Page, height: number, offsetTop = 0) {
	await page.evaluate(({ height, offsetTop }) => {
		const viewport = window.visualViewport;
		if (!viewport) throw new Error("The chat geometry test needs visualViewport");
		Object.defineProperties(viewport, {
			height: { configurable: true, get: () => height },
			offsetTop: { configurable: true, get: () => offsetTop },
		});
		viewport.dispatchEvent(new Event("resize"));
		viewport.dispatchEvent(new Event("scroll"));
	}, { height, offsetTop });
}

async function touchTarget(target: Locator) {
	await expect(target).toBeVisible();
	await expect.poll(() => target.evaluate(element => {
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

async function contained(target: Locator) {
	await expect(target).toBeVisible();
	await expect.poll(() => target.evaluate(element => {
		const box = element.getBoundingClientRect();
		const viewport = window.visualViewport;
		const top = viewport?.offsetTop ?? 0;
		return box.left >= -0.5 && box.right <= innerWidth + 0.5 && box.top >= top - 0.5 && box.bottom <= top + (viewport?.height ?? innerHeight) + 0.5;
	})).toBe(true);
}

async function noPageOverflow(page: Page) {
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

async function openChatControls(page: Page) {
	const trigger = page.getByTestId("mobile-chat-menu");
	await touchTarget(trigger);
	await expect(page.getByTestId("stats-bar")).toBeHidden();
	await trigger.tap();
	for (const id of ["stats-model", "stats-thinking"]) await touchTarget(page.getByTestId(id));
}

async function closeChatControls(page: Page) {
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("stats-bar")).toBeHidden();
}

async function microphoneOnly(page: Page, scope: Locator, submit: Locator) {
	await expect(page.getByTestId("dictation-toggle")).toHaveCount(1);
	await touchTarget(scope.getByTestId("dictation-toggle"));
	await expect(submit).toBeHidden();
}

async function submitOnly(page: Page, submit: Locator) {
	await expect(page.getByTestId("dictation-toggle")).toHaveCount(0);
	await expect(submit).toBeEnabled();
	await touchTarget(submit);
}

async function checkComposer(page: Page, sendLabel: string) {
	const composer = page.getByTestId("composer");
	const editor = composer.locator("[contenteditable=true]");
	const attach = composer.getByTestId("attach-files");
	const send = composer.getByRole("button", { name: sendLabel, exact: true });
	await expect.poll(() => editor.innerText()).toBe(longDraft);
	await touchTarget(attach);
	await submitOnly(page, send);
	await contained(editor);
	await expect.poll(() => editor.evaluate(field => {
		const css = getComputedStyle(field);
		const height = field.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
		return field.scrollHeight > field.clientHeight && height <= 4 * parseFloat(css.lineHeight) + 1;
	})).toBe(true);
	const bounds = (target: Locator) => target.evaluate(element => element.getBoundingClientRect().toJSON() as DOMRect);
	const [left, field, right] = await Promise.all([bounds(attach), bounds(editor), bounds(send)]);
	expect(left.right).toBeLessThanOrEqual(field.left + 0.5);
	expect(field.right).toBeLessThanOrEqual(right.left + 0.5);
	expect(Math.abs(left.bottom - right.bottom)).toBeLessThanOrEqual(2);
	await noPageOverflow(page);
}

async function choosePhoto(page: Page) {
	const add = page.getByTestId("composer").getByTestId("attach-files");
	await touchTarget(add);
	const [picker] = await Promise.all([page.waitForEvent("filechooser"), add.tap()]);
	expect(await picker.element().getAttribute("data-testid")).toBe("mobile-photo-input");
	// All bytes come from a synthetic canvas. The app can re-encode on intake.
	const png = await page.evaluate(() => {
		const canvas = document.createElement("canvas");
		canvas.width = 64;
		canvas.height = 40;
		const context = canvas.getContext("2d")!;
		context.fillStyle = "#2468ef";
		context.fillRect(0, 0, canvas.width, canvas.height);
		return canvas.toDataURL("image/png").split(",")[1]!;
	});
	await picker.setFiles({ name: "test.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
	const preview = page.getByTestId("mobile-photo-preview");
	await contained(preview);
	await expect.poll(() => preview.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(64);
	await touchTarget(page.getByTestId("mobile-photo-remove"));
}

async function readingLane(page: Page) {
	return page.getByRole("log").locator(":scope > div").first().evaluate(element => {
		const dock = document.querySelector("[data-dock-viewport]");
		if (!dock) throw new Error("The lesson needs its reading viewport and dock");
		const viewport = element.getBoundingClientRect();
		const bottom = Math.min(viewport.bottom, dock.getBoundingClientRect().top);
		return { x: viewport.left + 8, y: (viewport.top + bottom) / 2, height: bottom - viewport.top,
			scrollTop: element.scrollTop, maximum: element.scrollHeight - element.clientHeight };
	});
}

const readingInputNotes = new WeakSet<Page>();

async function wheelReadingArea(page: Page, delta: number, testInfo: TestInfo) {
	const lane = await readingLane(page);
	const mobileWebKit = testInfo.project.use.isMobile && page.context().browser()?.browserType().name() === "webkit";
	if (!readingInputNotes.has(page)) {
		readingInputNotes.add(page);
		const boundary = {
			project: testInfo.project.name,
			method: mobileWebKit ? "synthetic WheelEvent and DOM scroll: geometry setup only" : "trusted browser mouse.wheel",
			reason: mobileWebKit ? "Playwright explicitly rejects mouse.wheel in mobile WebKit; its touchscreen API supports taps only." : "The browser protocol supports wheel input in this project.",
			nativeIphoneSwipeVerifiedByThisTest: false,
			nativeGestureEvidence: "Separate Appium iOS PWA reading/Stats/Side/reprise checks; see docs/IOS_PWA_QA.md.",
		};
		testInfo.annotations.push({ type: "reading-input-boundary", description: boundary.method });
		await testInfo.attach("reading-input-boundary", { body: JSON.stringify(boundary, null, 2), contentType: "application/json" });
	}
	if (mobileWebKit) {
		// This is explicitly geometry setup, not a native gesture. The event
		// establishes reading intent before positioning the synthetic fixture;
		// clicks, hit tests, touch dimensions and scroll preservation stay real.
		await page.getByRole("log").locator(":scope > div").first().evaluate((scroller, { delta, x, y }) => {
			const target = document.elementFromPoint(x, y);
			if (!target || !scroller.contains(target)) throw new Error("Geometry setup must target the actual transcript reading lane");
			target.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: delta, deltaMode: 0 }));
			scroller.scrollTop += delta;
		}, { delta, x: lane.x, y: lane.y });
		return;
	}
	// The transcript gutter avoids nested code/table scroll containers.
	await page.mouse.move(lane.x, lane.y);
	await page.mouse.wheel(0, delta);
}

async function startReading(page: Page, testInfo: TestInfo) {
	await expect.poll(async () => (await readingLane(page)).height).toBeGreaterThan(0);
	await wheelReadingArea(page, -(await readingLane(page)).height, testInfo);
	await expect.poll(async () => {
		if (await page.getByTestId("conversation-scroll-bottom").isVisible()) return true;
		await wheelReadingArea(page, -(await readingLane(page)).height, testInfo);
		return false;
	}).toBe(true);
}

async function scrollIntoReadingArea(page: Page, target: Locator, testInfo: TestInfo) {
	await startReading(page, testInfo);
	let previous: number | null = null;
	await expect.poll(async () => {
		const lane = await readingLane(page);
		const box = await target.boundingBox();
		if (!box) return false;
		const delta = box.y + box.height / 2 - lane.y;
		if (Math.abs(delta) >= 1) {
			await wheelReadingArea(page, delta, testInfo);
			previous = null;
			return false;
		}
		const stable = previous !== null && Math.abs(lane.scrollTop - previous) < 1;
		previous = lane.scrollTop;
		return stable;
	}).toBe(true);
	await touchTarget(target);
}

async function readFromMiddle(page: Page, testInfo: TestInfo) {
	await startReading(page, testInfo);
	let previous: number | null = null;
	await expect.poll(async () => {
		const lane = await readingLane(page);
		const delta = lane.maximum * 0.4 - lane.scrollTop;
		if (Math.abs(delta) >= 1) {
			await wheelReadingArea(page, delta, testInfo);
			previous = null;
			return false;
		}
		const stable = previous !== null && Math.abs(lane.scrollTop - previous) < 1;
		previous = lane.scrollTop;
		return stable;
	}).toBe(true);
}

async function evidence(page: Page, testInfo: TestInfo, name: string) {
	await testInfo.attach(`${name}-geometry`, {
		body: JSON.stringify(await page.evaluate(() => ({
			layout: { width: innerWidth, height: innerHeight },
			visual: window.visualViewport && { width: visualViewport!.width, height: visualViewport!.height, offsetTop: visualViewport!.offsetTop },
			controls: [...document.querySelectorAll("[data-testid=composer], [data-testid=stats-bar], [data-testid=stats-detail], [data-testid=side-thread-popover], [data-testid=question-dock], [data-testid=practice-dock], [contenteditable=true], textarea, button")]
				.filter(element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0)
				.map(element => ({ testid: element.getAttribute("data-testid"), label: element.getAttribute("aria-label"), box: element.getBoundingClientRect().toJSON() })),
		})), null, 2),
		contentType: "application/json",
	});
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path, animations: "disabled" });
	await testInfo.attach(name, { path, contentType: "image/png" });
}

for (const locale of ["fr", "en"] as const) {
	const tr = (text: string) => translateUi(text, locale);
	test.describe(`Mobile lesson and composer · ${locale}`, () => {
		test.beforeEach(async ({ context, qa }) => {
			await context.addCookies([{ name: "lh-locale", value: locale, url: qa.origin }]);
		});

		test("the graph keeps six draft lines and primary actions reachable above a simulated keyboard", async ({ page, qa }, testInfo) => {
			await page.goto(qa.origin + "/?view=graph");
			const toggle = page.getByTestId("graph-composer-toggle");
			await touchTarget(toggle);
			await expect(toggle).toHaveAttribute("aria-expanded", "false");
			await toggle.tap();
			const graph = page.locator("[data-attachment-composer]");
			const editor = graph.locator("[contenteditable=true]");
			const send = page.getByRole("button", { name: tr("Start session"), exact: true });
			await microphoneOnly(page, graph, send);
			await editor.fill(longDraft);
			await expect.poll(() => editor.innerText()).toBe(longDraft);
			await submitOnly(page, send);
			for (const target of [page.getByTestId("attach-files"), page.getByTestId("stats-model"), page.getByTestId("stats-thinking")]) await touchTarget(target);
			await keyboardViewport(page, Math.min(420, page.viewportSize()!.height));
			await touchTarget(send);
			await expect.poll(() => editor.innerText()).toBe(longDraft);
			await noPageOverflow(page);
			await evidence(page, testInfo, "graph-keyboard-long-draft");
			await keyboardViewport(page, page.viewportSize()!.height);
			await toggle.tap();
			await expect(editor).toHaveCount(0);
			await toggle.tap();
			await expect.poll(() => editor.innerText()).toBe(longDraft);
		});

		test("new chat keeps a single row and four tabs until the keyboard opens", async ({ page, qa }, testInfo) => {
			await page.setViewportSize({ width: 320, height: 568 });
			await page.goto(qa.origin + "/chat/new");
			const tabs = page.getByTestId("mobile-tabs");
			await expect(tabs.getByRole("link")).toHaveCount(4);
			for (const link of await tabs.getByRole("link").all()) await touchTarget(link);
			const composer = page.getByTestId("composer");
			const editor = composer.locator("[contenteditable=true]");
			await microphoneOnly(page, composer, composer.getByRole("button", { name: tr("Send"), exact: true }));
			await editor.fill(longDraft);
			await checkComposer(page, tr("Send"));
			await evidence(page, testInfo, "new-chat-320px");
			await keyboardViewport(page, 360);
			await expect(tabs).toBeHidden();
			await checkComposer(page, tr("Send"));
			await openChatControls(page);
			for (const kind of ["model", "thinking"]) {
				const button = page.getByTestId("stats-" + kind);
				await expect(button).not.toHaveText("—");
				await button.tap();
				const menu = page.getByTestId(kind + "-menu");
				await contained(menu);
				await page.keyboard.press("Escape");
				await expect(menu).toBeHidden();
				await expect(button).toBeVisible();
			}
			await closeChatControls(page);
			await keyboardViewport(page, 568);
			await expect(tabs).toBeVisible();
			await checkComposer(page, tr("Send"));
		});

		for (const opening of [true, false]) {
			test(opening ? "a photo alone opens a new chat" : "a photo with text reaches an existing chat", async ({ page, qa }, testInfo) => {
				const id = opening ? "new" : (await (await qa.request("/api/chats", {
					method: "POST", body: { title: "Photo QA" },
				})).json()).id as string;
				await page.goto(qa.origin + "/chat/" + id);
				const composer = page.getByTestId("composer");
				const editor = composer.locator("[contenteditable=true]");
				const send = composer.getByRole("button", { name: tr("Send"), exact: true });
				const endpoint = qa.origin + "/api/chat";
				let submissions = 0;
				page.on("request", request => {
					if (request.method() === "POST" && request.url() === endpoint) submissions++;
				});
				const caption = opening ? "" : "Explique cette image.";
				await microphoneOnly(page, composer, send);
				if (caption) await editor.fill(caption);
				await choosePhoto(page);
				await submitOnly(page, send);
				await page.getByTestId("mobile-photo-remove").tap();
				await expect(page.getByTestId("mobile-photo-preview")).toHaveCount(0);
				await expect.poll(() => editor.innerText()).toBe(caption);
				if (opening) await microphoneOnly(page, composer, send);
				else await submitOnly(page, send);
				// Reselecting the same file should work even after removal.
				await choosePhoto(page);
				await submitOnly(page, send);
				await noPageOverflow(page);
				await evidence(page, testInfo, "photo-preview");

				expect(submissions).toBe(0);
				// Pause the local POST so even a fast fixture exposes the in-flight action.
				let release!: () => void;
				const gate = new Promise<void>(resolve => { release = resolve; });
				await page.route(endpoint, async route => {
					await gate;
					// This exact loopback URL is already allowed by the fixture.
					// Continue once here, without re-routing the request to its wildcard.
					await route.continue();
				}, { times: 1 });
				const [response] = await Promise.all([
					page.waitForResponse(r => r.url() === endpoint && r.request().method() === "POST"),
					(async () => {
						try {
							await send.tap();
							await expect.poll(() => submissions).toBe(1);
							await expect(send).toBeHidden();
							await submitOnly(page, composer.getByRole("button", { name: tr("Stop"), exact: true }));
						} finally { release(); }
					})(),
				]);
				expect(response.ok(), "The real local chat handler accepted the photo").toBe(true);
				const chatId = response.request().postDataJSON().chatId;
				if (!opening) expect(chatId).toBe(id);
				await expect(page).toHaveURL(qa.origin + "/chat/" + chatId);
				// Read back the stored user turn independently of the optimistic UI.
				await expect.poll(async () => {
					const record = await (await qa.request("/api/chats/" + chatId)).json();
					const messages = record.messages.filter((m: { role: string }) => m.role === "user");
					if (messages.length !== 1 || !Array.isArray(messages[0].content)) return null;
					return page.evaluate(async (parts: { type: string; mimeType: string; data: string; text: string }[]) => {
						const images = parts.filter(p => p.type === "image");
						if (images.length !== 1) return null;
						const image = new Image();
						image.src = "data:" + images[0]!.mimeType + ";base64," + images[0]!.data;
						await image.decode();
						return { width: image.naturalWidth, height: image.naturalHeight,
							text: parts.filter(p => p.type === "text").map(p => p.text).join("") };
					}, messages[0].content);
				}).toEqual({ width: 64, height: 40, text: caption });
				await expect(page.getByTestId("mobile-photo-preview")).toHaveCount(0);
				if (opening) await expect.poll(() => page.evaluate(id => sessionStorage.getItem("lh.openingPrompt." + id), chatId)).toBeNull();
				await microphoneOnly(page, composer, send);
				expect(submissions).toBe(1);
			});
		}

		test("reading keeps a single inline mic until the quiz opens, then a choice enables submit", async ({ page, qa }, testInfo) => {
			await page.goto(qa.origin + qa.manifest.paths.teach);
			const reading = page.getByTestId("reading-thinking-field");
			const reveal = page.getByTestId("teach-check-reveal");
			const dock = page.getByTestId("question-dock");
			const submit = dock.getByRole("button", { name: tr("Submit answer"), exact: true });
			await microphoneOnly(page, reading, submit);
			await touchTarget(reveal);
			await expect.poll(() => reading.evaluate(field => {
				const box = field.getBoundingClientRect();
				const mic = field.querySelector("[data-testid=dictation-toggle]")!.getBoundingClientRect();
				const editor = field.querySelector("[contenteditable=true]")!.getBoundingClientRect();
				return mic.left >= editor.right - 0.5 && mic.right <= box.right + 0.5 &&
					mic.top >= box.top - 0.5 && mic.bottom <= box.bottom + 0.5 &&
					mic.top < editor.bottom && mic.bottom > editor.top;
			})).toBe(true);
			await evidence(page, testInfo, "reading-inline-mic");
			await reveal.tap();
			await expect(reading.getByTestId("dictation-toggle")).toHaveCount(0);
			await microphoneOnly(page, dock, submit);
			const choice = dock.getByRole("radio", { name: /Deux potentiels/ });
			await choice.tap();
			await expect(choice).toBeChecked();
			await submitOnly(page, submit);
			await evidence(page, testInfo, "quiz-choice-before-submit");
		});

		test("long lesson, question draft and real local submit preserve the main composer", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
			await expect(page.getByTestId("mobile-tabs").getByRole("link")).toHaveCount(4);
			const transcript = page.getByRole("log").locator(":scope > div").first();
			await expect(page.locator("pre").first()).toBeAttached();
			await expect(page.locator("table").first()).toBeAttached();
			const coverage = page.getByTestId("coverage-ring");
			await touchTarget(coverage);
			await expect(coverage).toHaveAccessibleName(tr("How much of this session isn't mapped yet"));
			await expect.poll(() => coverage.locator("svg").evaluate(element => element.getBoundingClientRect().width)).toBe(20);
			await noPageOverflow(page);
			const reveal = page.getByTestId("teach-check-reveal");
			if (await reveal.isVisible()) await reveal.click();
			else {
				const collapsed = page.getByTestId("question-dock-bar");
				if (await collapsed.isVisible()) await collapsed.click();
			}
			const dock = page.getByTestId("question-dock");
			const answer = dock.locator("[data-testid=answer-field] [contenteditable=true]");
			const sendAnswer = dock.getByRole("button", { name: tr("Submit answer"), exact: true });
			await microphoneOnly(page, dock, sendAnswer);
			await answer.fill(longDraft);
			await keyboardViewport(page, Math.min(420, page.viewportSize()!.height));
			await sendAnswer.scrollIntoViewIfNeeded();
			await submitOnly(page, sendAnswer);
			await expect.poll(() => answer.innerText()).toBe(longDraft);
			await evidence(page, testInfo, "question-keyboard-long-draft");
			await sendAnswer.click();
			const composer = page.getByTestId("composer");
			await expect(composer).toBeVisible();
			await microphoneOnly(page, composer, composer.getByRole("button", { name: tr("Send"), exact: true }));
			const editor = composer.locator("[contenteditable=true]");
			await editor.fill(longDraft);
			await expect(page.getByTestId("mobile-tabs")).toBeHidden();
			await checkComposer(page, tr("Send"));
			await readFromMiddle(page, testInfo);
			await expect.poll(() => transcript.evaluate(element => element.scrollTop)).toBeGreaterThan(200);
			const position = await transcript.evaluate(element => element.scrollTop);
			await openChatControls(page);
			await touchTarget(page.getByTestId("stats-summary"));
			await page.getByTestId("stats-summary").tap();
			await contained(page.getByTestId("stats-detail"));
			await page.keyboard.press("Escape");
			await closeChatControls(page);
			await expect.poll(() => editor.innerText()).toBe(longDraft);
			await expect.poll(() => transcript.evaluate((element, savedPosition) => Math.abs(element.scrollTop - savedPosition), position)).toBeLessThan(2);
			await noPageOverflow(page);
			await evidence(page, testInfo, "lesson-middle-reading");
			const resume = page.getByRole("button", { name: tr("Scroll to bottom"), exact: true });
			await touchTarget(resume);
			await resume.click();
			await expect.poll(() => transcript.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
			await expect.poll(() => editor.innerText()).toBe(longDraft);
		});

		test("Practice preserves six thinking lines across rotation and a failed local submission", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}${qa.manifest.paths.practice}`);
			const dock = page.getByTestId("practice-dock");
			const collapsed = page.getByTestId("practice-dock-bar");
			if (await collapsed.isVisible()) await collapsed.click();
			await expect(dock).toHaveAttribute("data-problem", qa.manifest.problemCallId);
			const editor = dock.locator("[data-testid=practice-thinking-field] [contenteditable=true]");
			const send = page.getByTestId("practice-send");
			await microphoneOnly(page, dock, send);
			await editor.fill(longDraft);
			await keyboardViewport(page, Math.min(360, page.viewportSize()!.height));
			await send.scrollIntoViewIfNeeded();
			await submitOnly(page, send);
			await expect.poll(() => editor.innerText()).toBe(longDraft);
			await noPageOverflow(page);
			await evidence(page, testInfo, "practice-keyboard-long-draft");
			const portrait = page.viewportSize()!;
			await keyboardViewport(page, portrait.height);
			await page.setViewportSize({ width: 844, height: 390 });
			await keyboardViewport(page, 390);
			await send.scrollIntoViewIfNeeded();
			await touchTarget(send);
			await expect.poll(() => editor.innerText()).toBe(longDraft);
			await page.setViewportSize(portrait);
			await keyboardViewport(page, Math.min(420, portrait.height));
			let refused = false;
			const failure = "QA mobile: temporary local submission failure";
			await page.route("**/api/chat", async route => {
				const request = route.request();
				const body = request.method() === "POST" ? request.postDataJSON() as { chatId?: string; input?: { type?: string } } : null;
				if (!refused && body?.chatId === qa.manifest.practiceChatId && body.input?.type === "thinking") {
					refused = true;
					await route.fulfill({ status: 503, contentType: "text/plain", body: failure });
				} else await route.fallback();
			});
			await send.scrollIntoViewIfNeeded();
			await touchTarget(send);
			await send.click();
			await expect.poll(() => refused).toBe(true);
			await expect(page.getByText(failure, { exact: false })).toBeAttached();
			await expect.poll(() => editor.innerText()).toBe(longDraft);
			await expect(send).toBeEnabled();
			await send.click();
			await expect.poll(() => editor.innerText()).toBe("");
			await expect(page.getByText(longDraft, { exact: true })).toBeAttached();
			await expect(dock).toHaveAttribute("data-problem", qa.manifest.problemCallId);
			await microphoneOnly(page, dock, send);
			await evidence(page, testInfo, "practice-recovered-submission");
		});

		test("session stats remain on screen at 320px and retain desktop centering", async ({ page, qa }, testInfo) => {
			await page.setViewportSize({ width: 320, height: 568 });
			await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
			await openChatControls(page);
			await touchTarget(page.getByTestId("stats-summary"));
			await page.getByTestId("stats-summary").click();
			await contained(page.getByTestId("stats-detail"));
			await noPageOverflow(page);
			await evidence(page, testInfo, "stats-320px");
			await keyboardViewport(page, 360, 24);
			await contained(page.getByTestId("stats-detail"));
			const lastTurn = page.getByTestId("stats-detail").locator("li").last();
			await lastTurn.scrollIntoViewIfNeeded();
			await contained(lastTurn);
			await evidence(page, testInfo, "stats-keyboard-360px");
			await page.keyboard.press("Escape");
			await closeChatControls(page);
			await page.setViewportSize({ width: 1280, height: 720 });
			await expect(page.getByTestId("mobile-chat-menu")).toBeHidden();
			await page.getByTestId("stats-summary").click();
			await expect.poll(async () => {
				const anchor = await page.getByTestId("stats-summary").boundingBox();
				const panel = await page.getByTestId("stats-detail").boundingBox();
				return anchor && panel ? Math.abs(anchor.x + anchor.width / 2 - panel.x - panel.width / 2) : 1000;
			}).toBeLessThan(1);
		});

		test("side conversation keeps its draft and touch actions after opening and closing", async ({ page, qa }, testInfo) => {
			await page.goto(`${qa.origin}${qa.manifest.paths.source}`);
			const entry = page.getByTestId("side-conversation-button").first();
			await scrollIntoReadingArea(page, entry, testInfo);
			await touchTarget(entry);
			await entry.click();
			const input = page.getByTestId("side-thread-input");
			const mic = page.getByTestId("side-dictation-toggle");
			const send = page.getByRole("button", { name: tr("Send side question"), exact: true });
			await touchTarget(mic);
			await expect(send).toBeHidden();
			await input.fill(longDraft);
			await keyboardViewport(page, Math.min(360, page.viewportSize()!.height));
			const close = page.getByRole("button", { name: tr("Close side conversation"), exact: true });
			await touchTarget(close);
			await touchTarget(send);
			await expect(mic).toBeHidden();
			await contained(input);
			await expect(input).toHaveValue(longDraft);
			await evidence(page, testInfo, "side-keyboard-long-draft");
			await close.click();
			await expect(page.getByTestId("side-thread-popover")).toBeHidden();
			await keyboardViewport(page, page.viewportSize()!.height);
			await scrollIntoReadingArea(page, entry, testInfo);
			await entry.click();
			await expect(input).toHaveValue(longDraft);
			await send.click();
			await expect(page.getByTestId("side-helper-message")).toContainText("Réponse synthétique locale");
			await expect(input).toHaveValue("");
			await touchTarget(mic);
			await expect(send).toBeHidden();
			await noPageOverflow(page);
		});
	});
}
