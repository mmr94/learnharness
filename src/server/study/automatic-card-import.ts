import type { FlashcardsPluginHost } from "./flashcards.ts";

export interface AutomaticCardInput {
	id: string;
	notion: string;
	question: string;
	answer: string;
	chatId: string;
	messageId: string;
}

/** The worker retains the immutable intent until Flashcards acknowledges it.
 * The native handler commits the card and receipt together, so even a lost
 * response is safe to reconcile after restarting either side. */
export function createAutomaticCardImporter(
	getHost: () => Promise<FlashcardsPluginHost> = async () => (await import("../plugins.ts")).getPluginHost(),
) {
	return async function importAutomaticCard(input: AutomaticCardInput, check?: () => void): Promise<void> {
		const { id, notion, question, answer, chatId, messageId } = input;
		const host = await getHost();
		check?.();
		const receipt = await host.call("flashcards", "import-automatic-card", { id, notion, question, answer, chatId, messageId });
		if (!receipt || typeof receipt !== "object" || !("id" in receipt) || receipt.id !== id) {
			throw new Error("Flashcards did not acknowledge the automatic card.");
		}
	};
}

export const importAutomaticCard = createAutomaticCardImporter();

export async function listAutomaticCards(): Promise<AutomaticCardInput[]> {
	const host = await (await import("../plugins.ts")).getPluginHost();
	const cards = await host.call("flashcards", "list-automatic-cards");
	if (!Array.isArray(cards) || !cards.every(card => card && typeof card.id === "string" &&
		typeof card.question === "string" && typeof card.answer === "string" &&
		typeof card.notion === "string" && typeof card.chatId === "string" && typeof card.messageId === "string")) {
		throw new Error("Flashcards returned an invalid automatic card list.");
	}
	return cards.map(({ id, notion, question, answer, chatId, messageId }) => ({ id, notion, question, answer, chatId, messageId }));
}
