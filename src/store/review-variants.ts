import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "./atomic-write.ts";

type Variant = { hash: string; prompt: string };
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PER_CARD = 6;
const hashValid = (hash: unknown): hash is string => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);
const fields = (value: unknown, first: string, second: string): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value)
	&& Object.keys(value).length === 2 && Object.hasOwn(value, first) && Object.hasOwn(value, second);
const valid = (value: unknown): value is Variant => fields(value, "hash", "prompt") && hashValid(value.hash)
	&& typeof value.prompt === "string" && value.prompt.length <= 500 && !!value.prompt.trim();

/** Newest first across all cards. The array order is the only recency information stored. */
function newest(items: Variant[]) {
	const seen = new Map<string, Set<string>>();
	const result: Variant[] = [];
	let bytes = Buffer.byteLength(JSON.stringify({ version: 1, items: [] }));
	for (const item of items) {
		const prompts = seen.get(item.hash) ?? new Set<string>();
		if (prompts.size >= MAX_PER_CARD || prompts.has(item.prompt)) continue;
		bytes += Buffer.byteLength(JSON.stringify(item)) + (result.length ? 1 : 0);
		if (bytes > MAX_BYTES) break;
		prompts.add(item.prompt);
		seen.set(item.hash, prompts);
		result.push(item);
	}
	return result;
}

/** One synchronous writer per profile. No cue IDs, answers, grades or session identifiers. */
export function createReviewVariantHistory(directory: string) {
	const file = path.join(/* turbopackIgnore: true */ directory, "review-variant-history.json");
	function read(): Variant[] {
		const dir = fs.lstatSync(/* turbopackIgnore: true */ directory, { throwIfNoEntry: false });
		if (!dir) return [];
		if (!dir.isDirectory() || dir.mode & 0o022) throw new Error("Unsafe review history directory");
		let fd: number;
		try {
			fd = fs.openSync(/* turbopackIgnore: true */ file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw new Error("Cannot open review history");
		}
		try {
			const stat = fs.fstatSync(fd);
			if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 || stat.size > MAX_BYTES) throw new Error();
			// Limit the actual read too, and reject concurrent growth or truncation.
			const buffer = Buffer.alloc(stat.size + 1);
			let total = 0;
			while (total < buffer.length) {
				const count = fs.readSync(fd, buffer, total, buffer.length - total, null);
				if (!count) break;
				total += count;
			}
			if (total !== stat.size) throw new Error();
			const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total)));
			if (!fields(data, "version", "items") || data.version !== 1 || !Array.isArray(data.items)
				|| !data.items.every(valid) || newest(data.items).length !== data.items.length) throw new Error();
			return data.items;
		} catch {
			// Do not expose private text in parser errors or treat corruption as an empty history.
			throw new Error("Invalid review history");
		} finally { fs.closeSync(fd); }
	}
	return {
		previous(hash: string): string[] {
			if (!hashValid(hash)) throw new Error("Invalid review hash");
			return read().filter(item => item.hash === hash).map(item => item.prompt);
		},
		remember(items: Variant[]): void {
			if (!Array.isArray(items) || !items.every(valid)) throw new Error("Invalid review variants");
			if (!items.length) return;
			const previous = read();
			const recent = newest(items.map(({ hash, prompt }) => ({ hash, prompt })).reverse().concat(previous));
			if (recent.length === previous.length && recent.every((item, index) =>
				item.hash === previous[index]!.hash && item.prompt === previous[index]!.prompt)) return;
			fs.mkdirSync(/* turbopackIgnore: true */ directory, { recursive: true, mode: 0o700 });
			writeFileAtomicSync(file, JSON.stringify({ version: 1, items: recent }), { mode: 0o600 });
		},
	};
}
