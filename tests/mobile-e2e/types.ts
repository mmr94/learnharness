export interface MobileQaManifest {
	chatId: string;
	sheetId: string;
	quizId: string;
	practiceChatId: string;
	problemCallId: string;
	navigation: { chatId: string; path: string; count: number };
	paths: { source: string; teach: string; composer: string; practice: string; library: string; sheet: string; review: string };
	models: { strong: string; cheap: string; vision: string; alternative: string };
	decks: Array<{ deckId: string; name: string }>;
}

export interface MobileQaRequestOptions {
	method?: string;
	body?: unknown;
	expected?: number;
	headers?: Record<string, string>;
}

export interface MobileQaRuntime {
	origin: string;
	manifest: MobileQaManifest;
	artifactsDirectory: string;
	request(route: string, options?: MobileQaRequestOptions): Promise<Response>;
	close(): Promise<void>;
}
