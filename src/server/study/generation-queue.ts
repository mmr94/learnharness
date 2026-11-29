/** Immutable admission metadata for the bounded study-generation queue.
 * Learning evidence and lifecycle remain owned by the study store; native
 * workers take over execution only after an admission gets its slot. */
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { PluginModelSpec } from "../../core/plugin-agents.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

export interface StudyGenerationAdmission {
	schemaVersion: 1;
	generationId: string;
	position: number;
	model: PluginModelSpec;
	locale: "fr" | "en";
	maxOutputTokens: number;
}
const identity = z.string().regex(/^[A-Za-z0-9_-]{1,180}$/);
const schema = z.strictObject({
	schemaVersion: z.literal(1), generationId: identity, position: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
	model: z.strictObject({ provider: z.string().min(1).max(240), id: z.string().min(1).max(300),
		thinkingLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional() }),
	locale: z.enum(["fr", "en"]), maxOutputTokens: z.number().int().positive().max(4096),
});

export function createStudyGenerationQueue(directory: string) {
	const root = path.resolve(/* turbopackIgnore: true */ directory);
	const ensure = (create: boolean) => {
		let stat: fs.Stats;
		try { stat = fs.lstatSync(/* turbopackIgnore: true */ root); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			if (!create) return false;
			fs.mkdirSync(root, { recursive: true, mode: 0o700 }); stat = fs.lstatSync(root);
		}
		if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe study generation queue directory");
		return true;
	};
	const filename = (id: string) => {
		if (!identity.safeParse(id).success) throw new Error("Invalid study generation admission identity");
		return path.join(/* turbopackIgnore: true */ root, `${id}.json`);
	};
	const get = (id: string): StudyGenerationAdmission | null => {
		const file = filename(id); if (!ensure(false)) return null;
		let descriptor: number;
		try { descriptor = fs.openSync(/* turbopackIgnore: true */ file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
		try {
			const stat = fs.fstatSync(descriptor);
			if (!stat.isFile() || stat.size > 16384) throw new Error("Unsafe or oversized study generation admission");
			const value = schema.safeParse(JSON.parse(fs.readFileSync(descriptor, "utf8")));
			if (!value.success || value.data.generationId !== id) throw new Error("Invalid study generation admission record");
			return value.data;
		} finally { fs.closeSync(descriptor); }
	};
	return {
		get,
		save(input: StudyGenerationAdmission): void {
			const value = schema.parse(input);
			ensure(true);
			const previous = get(value.generationId);
			if (previous) {
				if (!isDeepStrictEqual(previous, value)) throw new Error("Study generation admission already belongs to different work");
				return;
			}
			writeFileAtomicSync(filename(value.generationId), JSON.stringify(value), { mode: 0o600 });
		},
	};
}
