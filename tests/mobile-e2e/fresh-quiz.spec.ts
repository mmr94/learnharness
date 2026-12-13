import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mockMobileSubmission } from "../../scripts/mobile-qa-model-server.mjs";
import type { ShortReviewSession } from "../../src/core";
import { expect, test } from "./fixtures";
import { translateUi } from "./i18n";
import type { MobileQaRuntime } from "./types";

async function seedAutomaticReview(qa: MobileQaRuntime) {
	const call = async (operation: string, input: unknown = {}) => {
		const response = await qa.request("/api/plugins/flashcards/call", { method: "POST", body: { operation, input } });
		const { result } = await response.json();
		expect(result, operation).toBeDefined();
		return result;
	};
	// Leave just the automatic card available to the ordinary Start review button.
	const { decks } = await call("get-state");
	for (const { id } of decks) await call("save-deck", { id, newLimit: 0 });
	const preferences = "/api/study/micro-preferences";
	const { revision } = await (await qa.request(preferences)).json();
	await qa.request(preferences, { method: "PUT", body: { expectedRevision: revision, enabled: true } });
	await call("import-automatic-card", {
		id: "qa-delay", chatId: qa.manifest.chatId, messageId: "m_mobile_pending", notion: "Durées successives",
		question: "Comment obtenir la durée de deux étapes successives ?",
		answer: "On additionne les durées des deux étapes.",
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
