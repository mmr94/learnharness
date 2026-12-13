/** Per-profile opt-in. The sheet setting and provider permissions are separate. */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { PATHS } from "../../../config.ts";
import { StudyDomainError } from "../../core/study.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

const schema = z.strictObject({ revision: z.int().positive(), enabled: z.boolean() });
type Preferences = z.infer<typeof schema>;

export function createMicroPreferences(directory: string) {
	const file = path.join(/* turbopackIgnore: true */ directory, "micro-preferences.json");
	const listeners = new Set<() => void>();
	function read(): Preferences {
		let fd: number | undefined;
		try {
			if (!fs.lstatSync(directory).isDirectory()) throw new Error();
			fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
			const stat = fs.fstatSync(fd);
			if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 || stat.mode & 0o077) throw new Error();
			return schema.parse(JSON.parse(fs.readFileSync(fd, "utf8")));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return { revision: 1, enabled: false };
			throw new StudyDomainError("storage_unavailable", "Cannot read automatic review settings.");
		} finally { if (fd !== undefined) fs.closeSync(fd); }
	}
	return {
		read,
		enabled(): boolean {
			try { return read().enabled; } catch { return false; }
		},
		onDisabled(listener: () => void) {
			listeners.add(listener);
			return () => { listeners.delete(listener); };
		},
		update(expectedRevision: number, enabled: boolean): Preferences {
			const current = read();
			if (current.revision !== expectedRevision) throw new StudyDomainError("conflict", "Automatic review settings changed.");
			const next = schema.parse({ revision: current.revision + 1, enabled });
			try {
				fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
				if (!fs.lstatSync(directory).isDirectory()) throw new Error();
				writeFileAtomicSync(file, JSON.stringify(next), { mode: 0o600 });
			} catch { throw new StudyDomainError("storage_unavailable", "Cannot save automatic review settings."); }
			if (!enabled) for (const listener of listeners) {
				// Consent is durably revoked even if a worker fails to clean up.
				try { listener(); } catch { console.warn("[study] Unable to cancel pending automatic reviews."); }
			}
			return next;
		},
	};
}

// Next can load the chat worker and the HTTP route in different bundles.
const profile = path.join(/* turbopackIgnore: true */ PATHS.data, "study");
const shared = globalThis as typeof globalThis & {
	__lhMicroPreferences?: { profile: string; settings: ReturnType<typeof createMicroPreferences> };
};
if (shared.__lhMicroPreferences?.profile !== profile) {
	shared.__lhMicroPreferences = { profile, settings: createMicroPreferences(profile) };
}
export const microPreferences = shared.__lhMicroPreferences.settings;
export const isMicroReviewEnabled = microPreferences.enabled;
export const onMicroReviewDisabled = microPreferences.onDisabled;
