import { getGraph } from "../../core/graph.ts";
import type { GraphNode } from "../../core/contracts/graph.ts";
import type { StudyConcept, StudyConceptPage } from "../../core/study-http.ts";
import { chatStore } from "../../store/chats.ts";
import { graphStore } from "../../store/graph.ts";

type PageRequest = { offset?: number; limit?: number; search?: string };
type LiveCard = { id: string; notion: string; question: string; answer: string; chatId: string; messageId: string };

function searchableName(text: string) {
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Project only the current page. Never send raw evidence, hidden cards, file
 * paths, or a stale chat anchor when the original lesson has been removed. */
export function conceptPage(
	{ offset = 0, limit = 20, search = "" }: PageRequest,
	cards: LiveCard[] | null,
	nodes: GraphNode[],
	messageIds: (chatId: string) => Set<string>,
	{ pending, failed }: { pending: number; failed: number },
): StudyConceptPage {
	const items: StudyConcept[] = [];
	// Match displayed names before paging, never hidden answers or metadata.
	const needle = searchableName(search.trim());
	const automatic = needle ? (cards ?? []).filter(card => searchableName(card.notion).includes(needle)) : cards ?? [];
	const graph = needle ? nodes.filter(node => searchableName(node.name).includes(needle)) : nodes;
	for (const { id, notion, question, answer, chatId, messageId } of automatic.slice(offset, offset + limit)) {
		items.push({ kind: "automatic", id, name: notion, question, answer, source: { chatId, messageId } });
	}
	const firstNode = Math.max(0, offset - automatic.length);
	const messages = new Map<string, Set<string>>();
	for (const node of graph.slice(firstNode, firstNode + limit - items.length)) {
		const source = node.provenance.find(({ chatId, messageId }) => {
			if (!messageId || !/^[A-Za-z0-9_-]{1,180}$/.test(chatId)) return false;
			if (!messages.has(chatId)) messages.set(chatId, messageIds(chatId));
			return messages.get(chatId)!.has(messageId);
		});
		items.push({ kind: "graph", id: node.id, name: node.name, statement: node.statement,
			...(source ? { source: { chatId: source.chatId, messageId: source.messageId } } : {}) });
	}
	return { items, total: automatic.length + graph.length, offset, limit, pending, failed, cardsUnavailable: cards === null };
}

export async function listConcepts(page: PageRequest) {
	const { microReviewNotions, microReviewStatus } = await import("./micro-queue.ts");
	// A disabled Flashcards plugin must not hide the learner's existing graph.
	const cards = await microReviewNotions().catch(() => null);
	return conceptPage(page, cards, getGraph(graphStore).nodes.reverse(),
		id => new Set(chatStore.getChat(id)?.messages.map(message => message.id)), microReviewStatus());
}
