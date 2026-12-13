/** Shared learning coach contracts. Timestamps are epoch milliseconds. */
export type CoachKind = "quiz" | "cloze" | "open" | "code" | "scenario" | "explain" | "diagram" | "practice";

export interface CoachCard {
	id: string;
	notion: string;
	question: string;
	answer: string;
	chatId: string;
	messageId: string;
	recordedAt: number;
	error?: string;
}

export interface CoachExercise {
	id: string;
	cardId: string;
	notion: string;
	kind: CoachKind;
	prompt: string;
	choices?: string[];
	hint: string;
	solution: string;
	explanation: string;
	createdAt: number;
	diagram?: string;
}

/** Project explicitly before sending a task to the learner. Omit only affects types. */
export type CoachTask = Omit<CoachExercise, "solution" | "explanation">;

export interface CoachAttempt {
	exerciseId: string;
	cardId: string;
	at: number;
	result: "correct" | "incorrect" | "partial" | "ungraded";
	assisted: boolean;
}

export type CoachLevel = "new" | "fragile" | "developing" | "solid";

export interface CoachConcept {
	name: string;
	level: CoachLevel;
	attempts: number;
	independent: number;
	lastAt: number | null;
	nextAt: number;
	cardIds: string[];
	related: string[];
}

export interface CoachPlan {
	concepts: CoachConcept[];
	tasks: CoachTask[];
	due: number;
	newAvailable: number;
	minutes: number;
	mistakes: number;
	nextLesson: string | null;
	preparing: boolean;
}

export interface CoachFeedback {
	attempt: CoachAttempt;
	solution: string;
	explanation: string;
	feedback: string;
}
