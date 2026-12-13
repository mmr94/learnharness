/** Internal-only synthetic profile. No production diagnostic route is added. */
import assert from "node:assert/strict";
import path from "node:path";
import { createStudyFlowFixture, studyFlowResult } from "../helpers/study-flow-fixture.ts";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { activeProblemOf, danglingQuestionOf, needsContinuation, newUserMessage, type LhMessage } from "../../src/core/native-messages.ts";
import { chatStore } from "../../src/store/chats.ts";
import { createPracticeGate, problemTool, type ProblemInput } from "../../src/agent/tools/practice.ts";
import { projectView } from "../../src/core/view.ts";
import { phaseAt3 } from "../../src/core/phases.ts";
import { AUTH_FILE, PATHS } from "../../config.ts";

const practiceStatement = [
	"# Mesurer la sortie d’un pont diviseur",
	"Cet exercice synthétique sert à vérifier la saisie et les actions du module Practice sur téléphone. Une source idéale de 3,3 V alimente deux résistances en série : R1 = 1 kΩ entre la source et la sortie, R2 = 2 kΩ entre la sortie et la masse.",
	"1. Dessinez ou décrivez le trajet du courant dans les deux résistances.",
	"2. Indiquez les deux points de référence entre lesquels le voltmètre doit être branché.",
	"3. Expliquez pourquoi le voltmètre idéal se branche en parallèle, sans couper le circuit.",
	"4. Écrivez la relation qui relie la tension de sortie aux trois valeurs connues.",
	"$$\nU_s = U_e \\frac{R_2}{R_1 + R_2}\n$$",
	"5. Calculez la tension de sortie en conservant les unités à chaque étape.",
	"6. Prédisez le signe de la mesure si les deux sondes du voltmètre sont inversées.",
	"7. Précisez pourquoi la tension est une comparaison entre deux points, plutôt qu’une propriété d’un point isolé.",
	"8. Comparez votre raisonnement à ce calcul de contrôle, sans exécuter de code.",
	"~~~cpp\nconst float expectedVoltage = 3.3f * 2000.0f / (1000.0f + 2000.0f);\n~~~",
	"9. Signalez une erreur de branchement possible et la manière de la repérer.",
	"10. Rédigez votre raisonnement en plusieurs lignes. Vous pouvez revenir à l’énoncé en faisant défiler sa zone, puis reprendre votre brouillon.",
].join("\n\n");

/** A native pose is active only after its successful persisted tool result.
 * Use the same gate/tool/storage seam as the real practice runtime. */
async function seedPracticeProblem(chatId: string) {
	const problemCallId = "problem_mobile_pending";
	const input = {
		statement: practiceStatement, mode: "composition",
		modelSolution: "Le voltmètre idéal compare la sortie et la masse en parallèle. Le courant vaut 3,3 V / 3 kΩ = 1,1 mA ; la sortie vaut 1,1 mA × 2 kΩ = 2,2 V. Inverser les sondes donne −2,2 V.",
	} satisfies ProblemInput;
	const gate = createPracticeGate({ chatId, chatStore });
	const acknowledgment = await problemTool(gate).execute(problemCallId, input);
	assert(!acknowledgment.isError); assert.equal(acknowledgment.terminate, true);
	const messages: LhMessage[] = [
		newUserMessage("Je souhaite m’entraîner à expliquer une mesure de tension dans un circuit simple."),
		{ ...fauxAssistantMessage([fauxToolCall("problem", input, { id: problemCallId })], { stopReason: "toolUse" }), id: "m_mobile_practice_problem" },
		{ role: "toolResult", id: "m_mobile_practice_ack", toolCallId: problemCallId, toolName: "problem", timestamp: Date.now(),
			content: acknowledgment.content, details: null, isError: false },
	];
	chatStore.saveMessages(chatId, messages);
	const saved = chatStore.getChat(chatId);
	assert(saved && saved.kind === "practice");
	assert.equal(activeProblemOf(saved.messages)?.toolCallId, problemCallId);
	assert.equal(needsContinuation(saved.messages), false);
	assert.equal(projectView(saved.messages).flatMap(message => message.parts).find(part => part.type === "tool-problem")?.state, "input-available");
	assert.equal(chatStore.listChats().find(chat => chat.id === chatId)?.pendingProblem, true);
	return problemCallId;
}

export const mobileLesson = `# Mesurer et expliquer une tension électrique

Cette leçon est un contenu synthétique de validation de l’interface. Elle permet de lire, écrire, dessiner et manipuler les panneaux sur un petit écran.

${Array.from({ length: 8 }, (_, index) => String.raw`## Étape ${index + 1} — Comparer les points du circuit

Une tension représente une différence de potentiel entre deux points. Avant de brancher le voltmètre, repérez la référence, indiquez les unités et expliquez votre prédiction. Cette explication volontairement longue sert à vérifier le retour à la question, le défilement et la lisibilité avec un clavier ouvert.

La relation $U = R \times I$ reste lisible lorsque l’on agrandit le texte. Une expression plus longue :

$$
U_{\mathrm{sortie}} = U_{\mathrm{entrée}} \frac{R_2}{R_1 + R_2}.
$$`).join("\n\n")}

\`\`\`cpp
// Ligne longue volontaire : le code doit défiler dans son bloc, sans élargir toute l’application.
const char* diagnostic = "capteur_temperature_adresse_0x48_reference_de_tension_3_3V_calibration_mesure_corrigee_et_commentaire_detaille";
for (int sample = 0; sample < 8; ++sample) {
  const float voltage = readSensor() * 3.3f / 4095.0f;
  logMeasurement(sample, voltage);
}
\`\`\`

| Point du circuit | Prédiction avant mesure | Mesure du voltmètre | Explication et incertitude |
| --- | --- | --- | --- |
| Entrée du pont diviseur | Trois virgule trois volts | À compléter | Vérifier la masse commune |
| Sortie du pont diviseur | Rapport des résistances | À compléter | Comparer les deux points choisis |

\`\`\`tikz
\\usepackage{tikz}
\\begin{document}
\\begin{tikzpicture}
\\draw[->](0,0)--(24,0);
\\node at (0,0.5){Entrée};
\\node at (12,0.5){Traitement};
\\node at (24,0.5){Sortie};
\\end{tikzpicture}
\\end{document}
\`\`\`

\`\`\`tikz
\\usepackage{circuitikz}
\\begin{document}
\\begin{circuitikz}
\\draw (0,0) to[R=$R$] (3,0);
\\end{circuitikz}
\\end{document}
\`\`\`

\`\`\`tikz
\\usepackage{pgfplots}
\\pgfplotsset{compat=1.16}
\\begin{document}
\\begin{tikzpicture}
\\begin{axis}[xlabel={$x$},ylabel={$f(x)$}]
\\addplot[domain=-2:2,samples=25]{x^2};
\\end{axis}
\\end{tikzpicture}
\\end{document}
\`\`\`

`;

/** A check only starts behind the reveal once the probe has succeeded. */
function seedTeachingCheck(chatId: string) {
	const question = {
		nodeId: "voltage", type: "check", question: "Que compare une tension ?",
		options: [{ value: "a", label: "Deux potentiels" }, { value: "b", label: "Deux courants" }],
		correctAnswer: "a", explanation: "Une tension est une différence de potentiel.",
	};
	const messages: LhMessage[] = [
		newUserMessage("Comment mesure-t-on une tension ?"),
		{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "mobile_probe" })], { stopReason: "toolUse" }), id: "m_mobile_probe" },
		{ role: "toolResult", id: "m_mobile_probe_result", toolCallId: "mobile_probe", toolName: "probe_done", timestamp: Date.now(),
			content: [], details: { ok: true }, isError: false },
		{ ...fauxAssistantMessage([fauxToolCall("send_to_user", { message: mobileLesson }, { id: "mobile_read" }),
			fauxToolCall("quiz", question, { id: "mobile_check" })], { stopReason: "toolUse" }), id: "m_mobile_check" },
	];
	chatStore.saveMessages(chatId, messages);
	const saved = chatStore.getChat(chatId)!;
	assert.equal(phaseAt3(projectView(saved.messages)), "teach");
	assert.equal(danglingQuestionOf(saved.messages)?.toolCallId, "mobile_check");
}

export async function seedMobileProfile(directory: string) {
	assert.equal(PATHS.chats, path.resolve(directory, "data/chats"), "Mobile QA seeding requires its scratch data directory.");
	assert.equal(AUTH_FILE, path.resolve(directory, "auth.json"), "Mobile QA seeding requires its scratch auth file.");
	const fixture = await createStudyFlowFixture({ directory, suffix: "mobile_qa", produce(source) {
		const result = studyFlowResult(source);
		return { ...result, title: "Fiche pratique — Mesurer une tension et expliquer le résultat sur un circuit à plusieurs références", method: mobileLesson,
			workedExample: result.workedExample + "\n\n" + mobileLesson,
			transferExercise: "Sur le schéma, tracez les deux sondes puis expliquez la lecture obtenue. " + "Justifiez le choix des points et des unités. ".repeat(20) };
	} });
	try {
		fixture.updateRecord(record => {
			const teacher = record.messages[0];
			assert(teacher?.role === "assistant");
			const send = teacher.content.find(item => item.type === "toolCall" && item.name === "send_to_user");
			assert(send && send.type === "toolCall"); send.arguments = { message: mobileLesson };
			record.title = "Électronique — comprendre une tension, expliquer les mesures et reprendre une longue leçon sur téléphone";
			record.turns = Array.from({ length: 16 }, (_, index) => ({
				id: "mobile_qa_turn_" + index, messageId: teacher.id, at: record.createdAt, model: "custom:qa-strong",
				steps: [{ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }],
			}));
			record.messages.push({ ...fauxAssistantMessage([fauxToolCall("explain", { nodeId: "voltage", type: "check", question: "Dessinez les deux sondes du voltmètre, puis expliquez pourquoi la mesure se fait entre ces deux points. Que se passe-t-il si les sondes sont inversées ?", correctAnswer: "La tension compare le potentiel de deux points. Brancher une sonde sur chaque point ; inverser les sondes inverse le signe de la mesure." }, { id: "quiz_mobile_pending" })], { stopReason: "toolUse" }), id: "m_mobile_pending" } as LhMessage);
		});
		const accepted = await fixture.generate(); const ready = await fixture.settle(accepted.id);
		assert.equal(ready.state, "ready"); assert(ready.appliedSheetId);
		const sheet = fixture.study.getSheet(ready.appliedSheetId)!;
		await fixture.cards.import({ sheetId: sheet.id, sheetVersion: sheet.version, expectedSheetRevision: sheet.revision, requestId: "mobile_cards" });
		assert.equal(danglingQuestionOf(fixture.record.messages)?.toolCallId, "quiz_mobile_pending");
		let practiceChatId = "", problemCallId = "", teachChatId = "";
		for (let index = 1; index <= 49; index++) {
			const chat = chatStore.createChat("Validation mobile — Session " + index + " — Comprendre une mesure, comparer les références et garder la navigation lisible", index % 3 === 0 ? "practice" : undefined);
			if (index === 1) {
				teachChatId = chat.id;
				seedTeachingCheck(chat.id);
				// Today resumes the original long lesson, not this extra quiz.
				fixture.updateRecord(record => { record.updatedAt = new Date(Date.now() + 1).toISOString(); });
			}
			if (index === 3) {
				practiceChatId = chat.id;
				problemCallId = await seedPracticeProblem(chat.id);
			}
		}
		assert(practiceChatId && problemCallId && teachChatId);
		assert.equal(chatStore.listChats().find(chat => chat.kind === "teach" && chat.messageCount > 0)?.id, fixture.record.id);
		return { chatId: fixture.record.id, sheetId: sheet.id, quizId: "quiz_mobile_pending",
			practiceChatId, problemCallId,
			navigation: { chatId: fixture.record.id, path: "/chat/" + fixture.record.id, count: 50 },
			paths: { source: "/chat/" + fixture.record.id, teach: "/chat/" + teachChatId, composer: "/", practice: "/chat/" + practiceChatId, library: "/study", sheet: "/study/" + sheet.id, review: "/review?sheetId=" + encodeURIComponent(sheet.id) } };
	} finally { await fixture.dispose(); }
}
