/** One synchronous writer per profile. No transcript copy, no writes to the
 * graph or chats. Only the import outbox temporarily retains Q/A content. */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { writeFileAtomicSync } from "./atomic-write.ts";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.string().min(1).max(200);
const timestamp = z.number().int().nonnegative();
const observation = z.strictObject({
	id: digest, notion: z.string().min(1).max(160), messageId: identity,
	error: z.string().min(1).max(400).optional(),
});
const draft = observation.extend({
	question: z.string().min(1).max(500), answer: z.string().min(1).max(1200),
	errorMessageId: identity.optional(),
});
const job = z.strictObject({
	owner: digest.optional(),
	id: z.string().uuid(), chatId: identity, fromIndex: z.number().int().nonnegative(),
	sources: z.array(digest).min(1).max(64), bytes: z.number().int().positive().max(131072),
	due: timestamp, waiting: z.boolean(), attempts: z.number().int().min(0).max(3),
	drafts: z.array(draft).max(6).optional(),
});
const ledger = z.strictObject({
	version: z.literal(1), jobs: z.array(job).max(2048),
	processed: z.array(digest).max(100_000),
	observations: z.array(observation.extend({
		chatId: identity, recordedAt: timestamp, source: digest, errorSource: digest.optional(),
	})).max(30_000),
});
export type MicroReviewJob = z.infer<typeof job>;
type Ledger = z.infer<typeof ledger>;
const LIMIT = 16 * 1024 * 1024;

export function createMicroReviewStore(directory: string) {
	const file = path.join(/* turbopackIgnore: true */ directory, "micro-reviews.json");
	function read(): Ledger {
		const dir = fs.lstatSync(/* turbopackIgnore: true */ directory, { throwIfNoEntry: false });
		if (dir && !dir.isDirectory()) throw new Error("Unsafe micro-review directory");
		let fd: number;
		try { fd = fs.openSync(/* turbopackIgnore: true */ file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, jobs: [], processed: [], observations: [] };
			throw error;
		}
		try {
			const stat = fs.fstatSync(fd);
			if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > LIMIT) throw new Error("Invalid micro-review ledger");
			return ledger.parse(JSON.parse(fs.readFileSync(fd, "utf8")));
		} finally { fs.closeSync(fd); }
	}
	function update(change: (state: Ledger) => void) {
		const state = read();
		change(state);
		const text = JSON.stringify(ledger.parse(state));
		if (Buffer.byteLength(text) > LIMIT) throw new Error("Micro-review ledger full");
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		writeFileAtomicSync(file, text, { mode: 0o600 });
	}
	return { read, update };
}
