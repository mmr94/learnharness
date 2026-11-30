import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { accountAuthorityHash, readPrivateJson, validUserId, writePrivateJson } from './accounts.mjs';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 365 * DAY_MS;
const hashToken = token => createHash('sha256').update(token).digest('hex');
function equalHashes(left, right) { return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex')); }
function validTime(value) { return Number.isSafeInteger(value) && value >= 0; }
function validateSessions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'version') || !Object.hasOwn(value, 'sessions') || value.version !== 1 || !Array.isArray(value.sessions) || value.sessions.length > 10000 || Object.keys(value).some(key => !['version', 'sessions'].includes(key))) throw new Error('Invalid session registry.');
  const hashes = new Set();
  for (const session of value.sessions) {
    if (!session || typeof session !== 'object' || Array.isArray(session) || !['tokenHash', 'authorityHash', 'userId', 'sessionVersion', 'parentHash', 'createdAt', 'expiresAt'].every(key => Object.hasOwn(session, key)) || Object.keys(session).some(key => !['tokenHash', 'authorityHash', 'userId', 'sessionVersion', 'parentHash', 'createdAt', 'expiresAt'].includes(key)) || !HASH_PATTERN.test(session.tokenHash) || !HASH_PATTERN.test(session.authorityHash) || !(session.parentHash === null || typeof session.parentHash === 'string' && HASH_PATTERN.test(session.parentHash) && session.parentHash !== session.tokenHash) || !validUserId(session.userId) || !Number.isSafeInteger(session.sessionVersion) || session.sessionVersion < 1 || !validTime(session.createdAt) || !validTime(session.expiresAt) || session.expiresAt <= session.createdAt || hashes.has(session.tokenHash)) throw new Error('Invalid session record.');
    hashes.add(session.tokenHash);
  }
  const byHash = new Map(value.sessions.map(session => [session.tokenHash, session]));
  for (const session of value.sessions) if (session.parentHash !== null) {
    const parent = byHash.get(session.parentHash);
    // A revoked root may be absent; its orphan children are simply invalid.
    // An existing parent, however, must be a root of the very same authority.
    if (parent && (parent.parentHash !== null || parent.userId !== session.userId || parent.sessionVersion !== session.sessionVersion || parent.authorityHash !== session.authorityHash || session.createdAt < parent.createdAt || session.expiresAt > parent.expiresAt)) throw new Error('Invalid parent session relationship.');
  }
  return value;
}

/** One gateway process owns this file; it never stores raw bearer tokens. */
export function createSessionStore(file, { now = Date.now, ttlMs = SESSION_TTL_MS, requirePrivateMode = true } = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > SESSION_TTL_MS) throw new Error('Invalid session lifetime.');
  const renewalIntervalMs = Math.min(DAY_MS, Math.ceil(ttlMs / 2));
  const read = () => validateSessions(readPrivateJson(file, { allowMissing: true, empty: { version: 1, sessions: [] }, requirePrivateMode }));
  const write = value => writePrivateJson(file, validateSessions(value));
  function findSession(token, accounts, renew) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
    const hash = hashToken(token), registry = read(), currentTime = now();
    const session = registry.sessions.find(entry => equalHashes(entry.tokenHash, hash));
    if (!validTime(currentTime) || !session || session.createdAt > currentTime || session.expiresAt <= currentTime) return null;
    const user = accounts.getById(session.userId);
    if (!user?.enabled || user.sessionVersion !== session.sessionVersion || !equalHashes(accountAuthorityHash(user), session.authorityHash)) return null;
    const parent = session.parentHash === null ? null : registry.sessions.find(entry => equalHashes(entry.tokenHash, session.parentHash));
    if (session.parentHash !== null) {
      if (!parent || parent.parentHash !== null || parent.userId !== session.userId || parent.sessionVersion !== session.sessionVersion || parent.createdAt > currentTime || parent.expiresAt <= currentTime || session.expiresAt > parent.expiresAt || !equalHashes(parent.authorityHash, session.authorityHash)) return null;
    }
    const renewedExpiry = currentTime + ttlMs;
    const renewalDue = validTime(renewedExpiry) && renewedExpiry - session.expiresAt >= renewalIntervalMs;
    if (renew && renewalDue) {
      // A child can stay active on its own origin. Extend its parent in the
      // same write, while preserving each sibling's independent expiry.
      if (parent && parent.expiresAt < renewedExpiry) parent.expiresAt = renewedExpiry;
      session.expiresAt = renewedExpiry;
      write(registry);
    }
    return { user, renewalDue: !renew && renewalDue, session: { id: session.tokenHash, userId: session.userId, createdAt: session.createdAt, expiresAt: session.expiresAt, sessionVersion: session.sessionVersion, parentHash: session.parentHash } };
  }
  return {
    file,
    /** @param {any} user @param {{parentHash?: string|null}} [options] */
    createSession(user, { parentHash = null } = {}) {
      if (!user?.enabled || !validUserId(user.id) || !Number.isSafeInteger(user.sessionVersion) || user.sessionVersion <= 0) throw new Error('Cannot create a session for an unavailable user.');
      if (!(parentHash === null || typeof parentHash === 'string' && HASH_PATTERN.test(parentHash))) throw new Error('Invalid parent session identity.');
      const createdAt = now();
      if (!validTime(createdAt) || !validTime(createdAt + ttlMs)) throw new Error('Invalid session time.');
      const next = read();
      next.sessions = next.sessions.filter(session => session.expiresAt > createdAt);
      if (next.sessions.length >= 10000) throw new Error('Session capacity reached.');
      const fingerprint = accountAuthorityHash(user);
      const parent = parentHash === null ? null : next.sessions.find(entry => equalHashes(entry.tokenHash, parentHash));
      if (parentHash !== null && (!parent || parent.parentHash !== null || parent.userId !== user.id || parent.sessionVersion !== user.sessionVersion || parent.createdAt > createdAt || !equalHashes(parent.authorityHash, fingerprint))) throw Object.assign(new Error('Parent session is unavailable for this account.'), { status: 401 });
      const token = randomBytes(32).toString('base64url');
      const expiresAt = parent === null ? createdAt + ttlMs : Math.min(createdAt + ttlMs, parent.expiresAt);
      next.sessions.push({ tokenHash: hashToken(token), authorityHash: fingerprint, userId: user.id, sessionVersion: user.sessionVersion, parentHash, createdAt, expiresAt });
      write(next);
      return { token, expiresAt, userId: user.id, parentHash };
    },
    getSession: (token, accounts) => findSession(token, accounts, false),
    renewSession: (token, accounts) => findSession(token, accounts, true),
    revokeSession(token) {
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return false;
      const hash = hashToken(token), next = read();
      const count = next.sessions.length;
      next.sessions = next.sessions.filter(entry => !equalHashes(entry.tokenHash, hash));
      if (next.sessions.length !== count) write(next);
      return next.sessions.length !== count;
    },
    revokeFamilyByHash(hash) {
      if (typeof hash !== 'string' || !HASH_PATTERN.test(hash)) return false;
      const next = read(), count = next.sessions.length;
      next.sessions = next.sessions.filter(entry => !equalHashes(entry.tokenHash, hash) && entry.parentHash !== hash);
      if (next.sessions.length !== count) write(next);
      return next.sessions.length !== count;
    },
    revokeUser(id) {
      if (!validUserId(id)) throw new Error('Invalid user identity.');
      const next = read(), count = next.sessions.length;
      next.sessions = next.sessions.filter(entry => entry.userId !== id);
      if (next.sessions.length !== count) write(next);
      return count - next.sessions.length;
    },
  };
}
