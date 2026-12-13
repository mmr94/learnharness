import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mockMobileSubmission } from "../../scripts/mobile-qa-model-server.mjs";
import type { ShortReviewSession } from "../../src/core";
import { expect, test } from "./fixtures";
import { translateUi } from "./i18n";
import type { MobileQaRuntime } from "./types";

const delayCard = {
	id: "qa-delay", notion: "Durées successives",
	question: "Comment obtenir la durée de deux étapes successives ?",
	answer: "On additionne les durées des deux étapes.",
};

async function seedAutomaticReview(qa: MobileQaRuntime, cards = [delayCard]) {
	const call = async (operation: string, input: unknown = {}) => {
		const response = await qa.request("/api/plugins/flashcards/call", { method: "POST", body: { operation, input } });
		const { result } = await response.json();
		expect(result, operation).toBeDefined();
		return result;
	};
	// Leave just the automatic cards available to the ordinary Start review button.
	const { decks } = await call("get-state");
	for (const { id } of decks) await call("save-deck", { id, newLimit: 0 });
	const preferences = "/api/study/micro-preferences";
	const { revision } = await (await qa.request(preferences)).json();
	await qa.request(preferences, { method: "PUT", body: { expectedRevision: revision, enabled: true } });
	for (const card of cards) await call("import-automatic-card", {
		...card, chatId: qa.manifest.chatId, messageId: "m_mobile_pending",
	});
}

const first = {
	prompt: "Une lecture de 2 ms est suivie d’une écriture de 3 ms. Quelle est la durée totale ?",
	correct: "5 ms", distractors: ["6 ms", "1 ms"],
	hint: "La deuxième opération commence à la fin de la première.",
	explanation: "Les durées des opérations se cumulent.",
};
const second = {
	prompt: "Un capteur attend 7 ms puis mesure pendant 4 ms. Quand le résultat est-il prêt ?",
	correct: "11 ms", distractors: ["3 ms", "28 ms"],
	hint: "Tiens compte du temps d’attente.",
	explanation: "Il faut ajouter la mesure au temps d’attente.",
};
const checkedExplanation = "La lecture et l’écriture se suivent, donc 2 ms + 3 ms = 5 ms.";

test("A fresh review prepares and checks a new quiz, resuming keeps the checked question without AI", async ({ page, context, qa }) => {
	await context.addCookies([{ name: "lh-locale", value: "fr", url: qa.origin }]);
	const { modelOrigin } = JSON.parse(readFileSync(join(qa.artifactsDirectory, "manifest.json"), "utf8"));
	const calls: { model: string; step: string }[] = [];
	let release!: () => void;
	const holdCheck = new Promise<void>(resolve => { release = resolve; });
	mockMobileSubmission(modelOrigin, async (model, input) => {
		const { items } = input as { items: { source: number; previous: string[]; prompt?: string; choices?: string[] }[] };
		const item = items[0]!;
		const source = item.source;
		calls.push({ model, step: item.choices ? "check" : "draft" });
		if (!item.choices) return { items: [{ source, quiz: item.previous.includes(first.prompt) ? second : first }] };
		if (item.prompt === first.prompt) await holdCheck;
		const correct = item.prompt === first.prompt ? first.correct : second.correct;
		if (!item.choices.includes(correct) || "correct" in item || "explanation" in item) return { items: [] };
		return { items: [{ source, correct, explanation: item.prompt === first.prompt ? checkedExplanation : "Le résultat arrive après 7 ms + 4 ms, soit 11 ms." }] };
	});
	await seedAutomaticReview(qa);
	const button = (label: string) => page.getByRole("button", { name: translateUi(label, "fr"), exact: true });
	const card = page.getByTestId("review-quiz");
	const choices = card.getByTestId("review-choice");
	const pair = ["draft", "check"].map(step => ({ model: qa.manifest.models.cheap, step }));
	const start = async () => {
		const response = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/study/reviews");
		await button("Start review").tap();
		const session = await (await response).json() as ShortReviewSession;
		expect(session).toMatchObject({ preparingQuizzes: true, elapsedActiveMs: 0, current: null });
		return session;
	};
	await page.goto("/review");
	await page.getByRole("radio", { name: translateUi("{minutes} minutes", "fr", { minutes: 3 }), exact: true }).check();
	expect(calls).toEqual([]);
	const session = await start();
	const read = async () => await (await qa.request(`/api/study/reviews/${session.id}`)).json() as ShortReviewSession;
	try {
		await expect.poll(() => calls).toEqual(pair);
		await expect(page.getByTestId("review-preparing")).toBeVisible();
		// Let the immediate "next" and one timed poll finish while the verifier is blocked.
		await expect.poll(async () => (await read()).revision).toBeGreaterThanOrEqual(session.revision + 2);
		expect(await read()).toMatchObject({ preparingQuizzes: true, current: null, elapsedActiveMs: 0, remainingMs: 180_000 });
		await expect(page.getByRole("timer")).toHaveText("3:00");
		await expect(card).toHaveCount(0);
	} finally { release(); }
	await expect(card).toContainText(first.prompt);
	const beforePause = (await read()).current!;
	await expect(choices).toContainText(beforePause.quiz!.choices);
	await button("Pause").tap();
	await expect(button("Resume review")).toBeVisible();
	await page.reload();
	await button("Resume review").tap();
	await expect(card).toContainText(first.prompt);
	await expect(choices).toContainText(beforePause.quiz!.choices);
	expect((await read()).current).toEqual(beforePause);
	await choices.filter({ hasText: first.correct }).tap();
	await expect(page.getByTestId("review-feedback")).toContainText(checkedExplanation);
	expect(calls).toEqual(pair);

	// End without rating so this same card is eligible for a real second session.
	await button("End session").tap();
	await button("Choose another session").tap();
	expect((await read()).counts.reviewed).toBe(0);
	const next = await start();
	expect(next.id).not.toBe(session.id);
	await expect(card).toContainText(second.prompt);
	await expect(choices.filter({ hasText: second.correct })).toBeVisible();
	expect(calls).toEqual([...pair, ...pair]);
});

test("Révision mixte · calcul sur un circuit puis explication libre, sans notation automatique", async ({ page, context, qa }, testInfo) => {
	const capture = async (name: string) => {
		const path = testInfo.outputPath(`${name}.png`);
		await page.screenshot({ path, animations: "disabled" });
		await testInfo.attach(name, { path, contentType: "image/png" });
	};
	await context.addCookies([{ name: "lh-locale", value: "fr", url: qa.origin }]);
	await seedAutomaticReview(qa, [{
		id: "qa-divider", notion: "Diviseur de tension",
		question: "Quelle est la tension de sortie d’un pont diviseur à vide avec deux résistances identiques ?",
		answer: "La tension au point milieu vaut la moitié de la tension d’alimentation.",
	}, {
		id: "qa-floating", notion: "Entrée flottante",
		question: "Que fait une résistance de tirage vers l’alimentation sur une entrée GPIO à haute impédance ?",
		answer: "Elle maintient un niveau haut lorsque le bouton vers la masse est ouvert. Sans elle, l’entrée flotte.",
	}]);
	const numeric = {
		kind: "numeric", unit: "V", correct: "3.3",
		prompt: "Le pont diviseur représenté est à vide. Quelle tension mesure-t-on en A par rapport à la masse ?",
		hint: "Compare les valeurs des deux résistances.",
		diagram: { kind: "divider", labels: ["fr", "6.6 V", "10 kΩ", "10 kΩ"] },
		explanation: "Les résistances identiques divisent la tension par deux.",
	};
	const explain = {
		kind: "explain", correct: "L’entrée flotte sans liaison à un potentiel défini.",
		prompt: "Sur un montage à bouton vers la masse, on retire le tirage haut. Pourquoi la lecture devient-elle instable bouton ouvert ?",
		hint: "Quels chemins électriques restent accessibles à la broche ?",
		explanation: "Une entrée à haute impédance ne fixe pas elle-même son potentiel.",
	};
	const calculated = "Les deux résistances égales se partagent les 6,6 V à parts égales.";
	const solution = "Le bouton ouvert et le tirage retiré laissent la broche flottante.";
	const { modelOrigin } = JSON.parse(readFileSync(join(qa.artifactsDirectory, "manifest.json"), "utf8"));
	const calls: string[] = [];
	mockMobileSubmission(modelOrigin, async (model, input) => {
		const { items } = input as { items: { prompt?: string; level?: string }[] };
		calls.push(model);
		if (items.length !== 2 || items.some(item => item.level !== "apply")) return { items: [] };
		if (!items[0]!.prompt) return { items: [{ source: 0, quiz: numeric }, { source: 1, quiz: explain }] };
		if (items.some(item => "correct" in item || "solution" in item || "explanation" in item)) return { items: [] };
		return { items: [
			{ source: 0, correct: "3,3", explanation: calculated },
			{ source: 1, correct: solution, explanation: explain.explanation },
		] };
	});
	const button = (label: string) => page.getByRole("button", { name: translateUi(label, "fr"), exact: true });
	const card = page.getByTestId("review-quiz");
	const feedback = card.getByTestId("review-feedback");
	await page.goto("/review");
	const started = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/study/reviews");
	await button("Start review").tap();
	const { id } = await (await started).json() as ShortReviewSession;
	const read = async () => await (await qa.request(`/api/study/reviews/${id}`)).json() as ShortReviewSession;
	await expect(card).toContainText(numeric.prompt);
	await expect(card.getByTestId("review-level")).toContainText("Mise en pratique");
	await expect(card.getByTestId("review-choice")).toHaveCount(0);
	const question = (await read()).current!.quiz!;
	expect(question).toMatchObject({ kind: "numeric", unit: "V" });
	expect(question).not.toHaveProperty("correctValue");
	expect(question).not.toHaveProperty("explanation");
	await expect.poll(() => card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
	const figure = card.getByTestId("review-figure");
	await expect(figure).toContainText("6,6 V");
	await expect(figure).toContainText("10 kΩ");
	await capture("review-divider");
	await figure.tap();
	const dialog = page.getByRole("dialog", { name: translateUi("Figure", "fr") });
	const diagram = dialog.getByRole("img", { name: question.diagram!.alt });
	const width = () => diagram.evaluate(el => el.getBoundingClientRect().width);
	const beforeZoom = await width();
	await button("Zoom in").tap();
	await expect.poll(width).toBeGreaterThan(beforeZoom);
	await capture("review-divider-zoom");
	await dialog.getByRole("button", { name: translateUi("Close", "fr"), exact: true }).tap();
	await expect(dialog).toBeHidden();

	const input = card.getByTestId("review-number");
	await expect(input).toHaveAttribute("inputmode", "decimal");
	await input.fill("3,30");
	await card.getByTestId("review-sign").tap();
	await expect(input).toHaveValue(/^[-−]3,30$/);
	await card.getByTestId("review-sign").tap();
	await expect(input).toHaveValue("3,30");
	await card.getByTestId("review-check").tap();
	await expect(feedback).toContainText(calculated);
	const answered = await read();
	expect(answered.current?.quiz).toMatchObject({ isCorrect: true });
	expect(answered.counts.reviewed).toBe(0);
	await button("Pause").tap();
	await expect(button("Resume review")).toBeVisible();
	await page.reload();
	await button("Resume review").tap();
	await expect(feedback).toContainText(calculated);
	expect((await read()).current).toEqual(answered.current);
	await button("Good").tap();

	await expect(card).toContainText(explain.prompt);
	await expect(input).toHaveCount(0);
	await expect(button("Good")).toBeHidden();
	expect((await read()).current?.quiz).not.toHaveProperty("solution");
	await capture("review-explain");
	await card.getByTestId("review-compare").tap();
	await expect(feedback).toContainText(solution);
	await expect(feedback).toContainText(explain.explanation);
	await capture("review-explain-feedback");
	const compared = await read();
	expect(compared.current?.quiz).not.toHaveProperty("isCorrect");
	expect(compared.counts).toMatchObject({ reviewed: 1, good: 1 });
	await button("Hard").tap();
	await expect(page.getByRole("heading", { name: translateUi("Time well spent", "fr") })).toBeVisible();
	expect((await read()).counts).toMatchObject({ reviewed: 2, good: 1, hard: 1 });
	expect(calls).toEqual([qa.manifest.models.cheap, qa.manifest.models.cheap]);
});
