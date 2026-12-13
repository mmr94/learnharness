import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isStoredReviewQuiz, type StoredReviewQuiz } from "../../core/study-review.ts";

const MAX_BANK_BYTES = 2 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const object = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function readBank(directory: string): unknown {
	// Every JSON file inside reviews/ is a session, including on older servers.
	const file = path.join(/* turbopackIgnore: true */ directory, "..", "quiz-bank.json");
	if (!fs.lstatSync(/* turbopackIgnore: true */ path.dirname(file)).isDirectory()) return;
	const fd = fs.openSync(/* turbopackIgnore: true */ file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
	try {
		const stat = fs.fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 || stat.size > MAX_BANK_BYTES) return;
		// Cap the actual read even if the file grows after fstat. Reject partial updates.
		const buffer = Buffer.alloc(stat.size + 1);
		let total = 0;
		while (total < buffer.length) {
			const count = fs.readSync(fd, buffer, total, buffer.length - total, null);
			if (!count) break;
			total += count;
		}
		if (total !== stat.size) return;
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total)));
	} finally { fs.closeSync(fd); }
}

/** Keep the source immutable, even when it is a verified per-session variant. */
export function shuffleReviewQuiz(quiz: StoredReviewQuiz): StoredReviewQuiz {
	if (quiz.kind === "numeric" || quiz.kind === "explain") return structuredClone(quiz);
	const choices = [...quiz.choices];
	const correct = choices[quiz.correctIndex]!;
	for (let i = choices.length - 1; i > 0; i--) {
		const j = crypto.randomInt(i + 1);
		[choices[i], choices[j]] = [choices[j]!, choices[i]!];
	}
	return { ...quiz, choices, correctIndex: choices.indexOf(correct) };
}

/** Called once per new presentation. Persist the result to resume in the same order. */
export function loadReviewQuiz(directory: string, contentHash: string | undefined): StoredReviewQuiz | undefined {
	if (typeof contentHash !== "string" || !HASH.test(contentHash)) return;
	try {
		const bank = readBank(directory);
		if (!object(bank) || bank.version !== 1 || Object.keys(bank).length !== 2 || !object(bank.cards)
			|| !Object.keys(bank.cards).every(key => HASH.test(key))) return;
		const quiz = bank.cards[contentHash];
		if (!isStoredReviewQuiz(quiz) || quiz.selectedIndex !== undefined || quiz.enteredValue !== undefined) return;
		return shuffleReviewQuiz(quiz);
	} catch {
		// Private and optional. A missing or unreadable bank leaves the native card intact.
		return;
	}
}
