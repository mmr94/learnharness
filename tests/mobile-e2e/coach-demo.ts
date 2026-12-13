/** LH_COACH_DEMO=1 npm run mobile:qa:serve. The normal QA fixture first
 * asserts a fresh disposable profile. No coach behaviour is mocked in Next. */
import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { seedMobileProfile as seedBase } from "./seed.ts";
import { createCoachRuntime } from "../../src/server/study/coach-runtime.ts";
import { createMicroReviewQueue } from "../../src/server/study/micro-queue.ts";
import { importAutomaticCard, listAutomaticCards } from "../../src/server/study/automatic-card-import.ts";
import { microMessages } from "../../src/server/study/micro-messages.ts";
import { getPluginHost } from "../../src/server/plugins.ts";
import { chatStore } from "../../src/store/chats.ts";
import { newUserMessage } from "../../src/core/native-messages.ts";
import { readCoachDraft } from "../../src/agent/coach.ts";
import { readMicroReviewResult } from "../../src/agent/micro-review.ts";
import { createFlashcardsAdapter } from "../../src/server/study/flashcards.ts";

const cards = [
	{ notion: "Loi d’Ohm", question: "Comment obtenir la tension aux bornes d’une résistance ?",
		answer: "On multiplie la résistance en ohms par le courant en ampères." },
	{ notion: "Polarité", question: "Que se passe-t-il quand on inverse les sondes d’un voltmètre ?",
		answer: "La tension mesurée change de signe, sans changer de valeur absolue." },
	{ notion: "Pont diviseur", question: "Quelle tension mesure-t-on sur la résistance du bas si les deux résistances sont identiques ?",
		answer: "Sans charge, les deux résistances identiques se partagent également la tension d’entrée." },
];

const questions = [
	{ prompt: "Une résistance de 100 Ω est traversée par 20 mA. Quelle tension mesures-tu ?",
		choices: ["0,2 V", "2 V", "20 V"], solution: "2 V", hint: "Convertis les milliampères en ampères.",
		explanation: "20 mA valent 0,020 A. Le produit de 100 Ω par 0,020 A donne 2 V." },
	{ prompt: "Tu lis −3 300 mV. Que liras-tu en volts si tu échanges les sondes ?",
		choices: ["3,3 V", "0 V", "−3,3 V"], solution: "3,3 V", hint: "Le voltmètre compare deux potentiels dans un ordre précis.",
		explanation: "Changer l’ordre de la soustraction inverse le signe de la tension." },
	{ prompt: "Un pont sans charge comporte deux résistances identiques alimentées sous 5 V. Quelle est la tension de sortie ?",
		choices: ["5 V", "1 V", "2,5 V"], solution: "2,5 V", hint: "Les deux résistances sont parcourues par le même courant.",
		explanation: "Chaque résistance reçoit la moitié de la tension d’entrée, soit 5 V ÷ 2." },
];

export async function seedMobileProfile(directory: string) {
	const manifest = await seedBase(directory);
	const study = path.join(directory, "data", "study");
	const host = await getPluginHost();
	try {
		await host.setEnabled("flashcards", true);
		const lesson = chatStore.createChat("Électronique — mesurer une tension");
		const teacher = { ...fauxAssistantMessage([{ type: "text", text: cards.map(c => c.answer).join("\n\n") }]), id: "m_demo_ohm" };
		chatStore.saveMessages(lesson.id, [newUserMessage("Comment prévoir la tension dans un circuit ?"), teacher]);

		// Advance a private clock instead of waiting two days for a second
		// session. Only the fixture's model responses are predetermined.
		const day = 86_400_000;
		let now = Date.now() - 2 * day - 120_000;
		const queue = createMicroReviewQueue({
			directory: study, now: () => now, messages: microMessages, enabled: () => true,
			admit: async () => {}, publish: importAutomaticCard, activeCards: listAutomaticCards,
			analyze: async messages => readMicroReviewResult({
				cards: cards.map(c => ({ ...c, source: 1, quote: c.answer })),
			}, messages),
		});
		queue.enqueue(lesson.id, 0);
		now += 120_000;
		await queue.drain();
		assert.equal((await queue.notions()).length, cards.length);
		const flashcards = createFlashcardsAdapter({ getHost: () => host });
		const coach = createCoachRuntime({
			directory: study, now: () => now, enabled: () => true,
			cards: queue.notions, readiness: () => flashcards.readiness(),
			grade: async () => { throw new Error("The demo uses locally graded quizzes only."); },
			prepare: async (sources, attempts, _signal, previous = []) => {
				const draft = readCoachDraft({ exercises: sources.map((card, source) => {
					const index = cards.findIndex(c => c.notion === card.notion);
					const initial = index === 0 && !attempts.some(a => a.cardId === card.id);
					const task = initial ? {
						prompt: "Quelle tension obtient-on avec 10 Ω et 2 A ?", choices: ["5 V", "20 V"], solution: "20 V",
						hint: "Utilise la loi d’Ohm.", explanation: "10 Ω × 2 A donnent 20 V.",
					} : questions[index];
					return { ...task, source, kind: "quiz" };
				}) }, sources, previous);
				return {
					exercises: draft.exercises.map(({ source, ...task }) => ({ ...task, id: randomUUID(),
						cardId: sources[source]!.id, notion: sources[source]!.notion, createdAt: now })),
					nextLesson: "Prédire la tension d’un pont diviseur, puis vérifier sa polarité au voltmètre.",
				};
			},
		});
		await coach.drain();
		const initial = (await coach.getCoachPlan()).tasks.find(item => item.notion === cards[0]!.notion);
		assert(initial);
		const response = await coach.submitCoachAnswer({ exerciseId: initial.id, answer: "5 V", assisted: false });
		assert.equal(response.attempt.result, "incorrect");
		now += 2 * day;
		await coach.drain();
		const plan = await coach.getCoachPlan();
		assert.equal(plan.mistakes, 1);
		assert.equal(plan.tasks.length, 3);
		assert(!plan.tasks.some(item => item.id === initial.id));
		manifest.navigation.count++;
		return { ...manifest, coach: { lessonId: lesson.id, exercises: plan.tasks.length } };
	} finally { await host.dispose(); }
}
