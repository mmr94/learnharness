import fs from "node:fs";
import { StudyReminderError, type StudyReminderAuthority } from "../../core/study-reminders.ts";

const MAX_LEASE_BYTES = 2048;
const ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export function validStudyReminderAuthority(value: unknown, now = Date.now()): value is StudyReminderAuthority {
	if (!value || typeof value !== "object") return false;
	const lease = value as StudyReminderAuthority;
	return typeof lease.accountId === "string" && ID.test(lease.accountId) && typeof lease.authorityHash === "string" && /^[a-f0-9]{64}$/.test(lease.authorityHash) &&
		lease.enabled === true && Number.isSafeInteger(lease.issuedAt) && Number.isSafeInteger(lease.expiresAt) &&
		lease.issuedAt <= now && now < lease.expiresAt && lease.expiresAt > lease.issuedAt && lease.expiresAt - lease.issuedAt <= 30_000;
}

/** Reads the gateway-owned directory mounted read-only into this runtime.
 * Absence, a stale lease, a changed account or malformed bytes never grant a
 * fallback authority, including local development. No contents are logged. */
export function createStudyReminderAuthorityReader(options: { accountId?: string; file?: string; now?: () => number } = {}) {
	const accountId = options.accountId ?? process.env.LH_ACCOUNT_ID;
	const file = options.file ?? process.env.LH_ACCOUNT_AUTHORITY_FILE;
	const now = options.now ?? Date.now;
	return (): StudyReminderAuthority | null => {
		if (!accountId || !ID.test(accountId) || !file) return null;
		let fd: number | undefined;
		try {
			fd = fs.openSync(/* turbopackIgnore: true */ file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
			const stat = fs.fstatSync(fd);
			if (!stat.isFile() || stat.size > MAX_LEASE_BYTES || (stat.mode & 0o077) !== 0) return null;
			const bytes = fs.readFileSync(fd, "utf8");
			if (Buffer.byteLength(bytes) > MAX_LEASE_BYTES) return null;
			const value: unknown = JSON.parse(bytes);
			if (!value || typeof value !== "object" || Array.isArray(value)) return null;
			const record = value as Record<string, unknown>;
			if (Object.keys(record).sort().join(",") !== "authorityHash,enabled,expiresAt,id,issuedAt,schemaVersion" || record.schemaVersion !== 1 || record.id !== accountId) return null;
			const lease = { accountId, authorityHash: record.authorityHash, enabled: record.enabled, issuedAt: record.issuedAt, expiresAt: record.expiresAt };
			return validStudyReminderAuthority(lease, now()) ? lease : null;
		} catch { return null; }
		finally { if (fd !== undefined) fs.closeSync(fd); }
	};
}
export function requireStudyReminderAuthority(value: unknown, now: number): StudyReminderAuthority {
	if (!validStudyReminderAuthority(value, now)) throw new StudyReminderError("authority_unavailable");
	return value;
}
