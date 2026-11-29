import fs from "node:fs";
import path from "node:path";
import { createECDH } from "node:crypto";
import { z } from "zod";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import {
	DEFAULT_STUDY_REMINDER_PREFERENCES, parseStudyReminderPreferences, parseStudyPushSubscription,
	StudyReminderError, type ReminderAttemptResult, type StudyPushSubscription,
	type StudyReminderPreferences,
} from "../../core/study-reminders.ts";

export interface StoredReminderDevice {
	id: string;
	label: string;
	accountId: string;
	authorityHash: string;
	subscription: StudyPushSubscription;
	createdAt: string;
	updatedAt: string;
	lastAttemptAt: string | null;
	lastAcceptedAt: string | null;
	lastAcceptedDate: string | null;
	lastResult: ReminderAttemptResult | null;
	needsRenewal: boolean;
}
export type ReminderJobState = "pending" | "sending" | ReminderAttemptResult;
export interface ReminderJob {
	id: string;
	deviceId: string;
	accountId: string;
	authorityHash: string;
	kind: "scheduled" | "test";
	localDate: string;
	state: ReminderJobState;
	createdAt: string;
	expiresAt: string;
	nextAttemptAt: string;
	attempts: number;
}
export interface ReminderState {
	schemaVersion: 1;
	preferences: StudyReminderPreferences;
	preferencesRevision: number;
	devices: StoredReminderDevice[];
	jobs: ReminderJob[];
}
export interface ReminderVapidKeys { publicKey: string; privateKey: string; subject: string }

const date = z.string().datetime();
const identity = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const shortId = z.string().regex(/^[a-f0-9]{32,64}$/);
const nullableDate = date.nullable();
const outcome = z.enum(["accepted", "failed", "uncertain", "expired", "cancelled"]);
const deviceSchema = z.strictObject({
	id: shortId, label: z.string().max(80).regex(/^[^\x00-\x1f\x7f]*$/), accountId: identity, authorityHash: hash,
	subscription: z.unknown().transform(value => parseStudyPushSubscription(value)),
	createdAt: date, updatedAt: date, lastAttemptAt: nullableDate, lastAcceptedAt: nullableDate,
	lastAcceptedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), lastResult: outcome.nullable(), needsRenewal: z.boolean(),
});
const jobSchema = z.strictObject({
	id: hash, deviceId: shortId, accountId: identity, authorityHash: hash,
	kind: z.enum(["scheduled", "test"]), localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	state: z.enum(["pending", "sending", "accepted", "failed", "uncertain", "expired", "cancelled"]),
	createdAt: date, expiresAt: date, nextAttemptAt: date, attempts: z.number().int().min(0).max(10),
});
const stateSchema = z.strictObject({
	schemaVersion: z.literal(1), preferences: z.unknown().transform(value => parseStudyReminderPreferences(value)),
	preferencesRevision: z.number().int().nonnegative().default(0),
	devices: z.array(deviceSchema).max(10), jobs: z.array(jobSchema).max(4096),
}).refine(value => new Set(value.devices.map(device => device.id)).size === value.devices.length && new Set(value.jobs.map(job => job.id)).size === value.jobs.length);
const MAX_STATE_BYTES = 4 * 1024 * 1024;
const MAX_KEY_BYTES = 4096;

function readPrivateJson(file: string, limit: number): unknown | null {
	let fd: number | undefined;
	try {
		fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
		const stat = fs.fstatSync(fd);
		if (!stat.isFile() || stat.size > limit || (stat.mode & 0o077) !== 0 || stat.nlink !== 1) throw new StudyReminderError("storage_unavailable");
		const text = fs.readFileSync(fd, "utf8");
		if (Buffer.byteLength(text) > limit) throw new StudyReminderError("storage_unavailable");
		return JSON.parse(text) as unknown;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw new StudyReminderError("storage_unavailable");
	} finally { if (fd !== undefined) fs.closeSync(fd); }
}
function writePrivateJson(file: string, value: unknown, limit: number) {
	const text = JSON.stringify(value);
	if (Buffer.byteLength(text) > limit) throw new StudyReminderError("storage_unavailable");
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		writeFileAtomicSync(file, `${text}\n`, { mode: 0o600 });
		// The shared helper fsyncs the file before rename, but not its parent.
		// An external send may start only after the new directory entry is also
		// durable. Unsupported/read-only filesystems fail closed, without
		// weakening the global writer's cross-platform compatibility policy.
		const directory = fs.openSync(path.dirname(file), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
		try {
			if (!fs.fstatSync(directory).isDirectory()) throw new Error("Invalid private directory");
			fs.fsyncSync(directory);
		} finally { fs.closeSync(directory); }
	} catch { throw new StudyReminderError("storage_unavailable"); }
}

/** Fresh synchronous read/modify/atomic replace, then parent-directory fsync,
 * with no await inside a transaction. The deployment's one-writer-per-profile
 * rule still applies; the composition root owns one global scheduler. */
export function createStudyReminderStore(options: { directory: string }) {
	const stateFile = path.join(/* turbopackIgnore: true */ options.directory, ".env.study-reminders.json");
	const keysFile = path.join(/* turbopackIgnore: true */ options.directory, ".env.study-webpush");
	const read = (): ReminderState => {
		const value = readPrivateJson(stateFile, MAX_STATE_BYTES);
		if (value === null) return { schemaVersion: 1, preferences: structuredClone(DEFAULT_STUDY_REMINDER_PREFERENCES), preferencesRevision: 0, devices: [], jobs: [] };
		try { return stateSchema.parse(value) as ReminderState; }
		catch { throw new StudyReminderError("storage_unavailable"); }
	};
	return {
		stateFile, keysFile, read,
		mutate<T>(change: (state: ReminderState) => T): T {
			const state = read();
			const before = JSON.stringify(state);
			const result = change(state);
			try { stateSchema.parse(state); } catch { throw new StudyReminderError("storage_unavailable"); }
			if (JSON.stringify(state) !== before) writePrivateJson(stateFile, state, MAX_STATE_BYTES);
			return result;
		},
		vapid(subject: string, allowCreate = true): ReminderVapidKeys {
			const value = readPrivateJson(keysFile, MAX_KEY_BYTES);
			if (value !== null) {
				try {
					const parsed = z.strictObject({ schemaVersion: z.literal(1), publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/), privateKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/), subject: z.string().url() }).parse(value);
					const curve = createECDH("prime256v1");
					curve.setPrivateKey(Buffer.from(parsed.privateKey, "base64url"));
					if (curve.getPublicKey().toString("base64url") !== parsed.publicKey || parsed.subject !== subject) throw new Error("Invalid key binding");
					return { publicKey: parsed.publicKey, privateKey: parsed.privateKey, subject: parsed.subject };
				} catch { throw new StudyReminderError("storage_unavailable"); }
			}
			if (!allowCreate) throw new StudyReminderError("storage_unavailable");
			const curve = createECDH("prime256v1"); curve.generateKeys();
			const privateBytes = curve.getPrivateKey();
			const keys = { publicKey: curve.getPublicKey().toString("base64url"), privateKey: Buffer.concat([Buffer.alloc(32 - privateBytes.length), privateBytes]).toString("base64url"), subject };
			writePrivateJson(keysFile, { schemaVersion: 1, ...keys }, MAX_KEY_BYTES);
			return keys;
		},
	};
}
export type StudyReminderStore = ReturnType<typeof createStudyReminderStore>;
