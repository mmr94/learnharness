import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { accountAuthorityHash, readPrivateJson, validUserId, validateUsers, writePrivateJson } from './accounts.mjs';

const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const FIELDS = ['tokenHash', 'authorityHash', 'userId', 'next', 'parentHash', 'createdAt', 'expiresAt'];
const hashTicket = value => createHash('sha256').update(value).digest('hex');
const equalHashes = (left, right) => timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
const validTime = value => Number.isSafeInteger(value) && value >= 0;

/** Kept independent from UI rendering: transfer destinations are same-origin
 * absolute paths, never a URL or a client-selected upstream. */
export function validHandoffNext(value) {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return false;
  try { return new URL(value, 'https://handoff.invalid').origin === 'https://handoff.invalid'; }
  catch { return false; }
}
function validateHandoffs(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'version') || !Object.hasOwn(value, 'handoffs') || Object.keys(value).some(key => !['version', 'handoffs'].includes(key)) || value.version !== 1 || !Array.isArray(value.handoffs) || value.handoffs.length > 10000) throw new Error('Invalid login handoff registry.');
  const hashes = new Set();
  for (const handoff of value.handoffs) {
    if (!handoff || typeof handoff !== 'object' || Array.isArray(handoff) || !FIELDS.every(key => Object.hasOwn(handoff, key)) || Object.keys(handoff).some(key => !FIELDS.includes(key)) || !HASH_PATTERN.test(handoff.tokenHash) || !HASH_PATTERN.test(handoff.authorityHash) || !validUserId(handoff.userId) || !(handoff.parentHash === null || typeof handoff.parentHash === 'string' && HASH_PATTERN.test(handoff.parentHash)) || !validHandoffNext(handoff.next) || !validTime(handoff.createdAt) || !validTime(handoff.expiresAt) || handoff.expiresAt <= handoff.createdAt || hashes.has(handoff.tokenHash)) throw new Error('Invalid login handoff record.');
    hashes.add(handoff.tokenHash);
  }
  return value;
}

/** A single gateway owns this file. Transfer tickets are short-lived, hashed,
 * bound to one runtime identity, and durably removed before admission. */
export function createHandoffStore(file, { now = Date.now, ttlMs = 60_000, requirePrivateMode = true } = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 300_000) throw new Error('Invalid login handoff lifetime.');
  const read = () => validateHandoffs(readPrivateJson(file, { allowMissing: true, empty: { version: 1, handoffs: [] }, requirePrivateMode }));
  const write = value => writePrivateJson(file, validateHandoffs(value));
  return {
    file,
    /** @param {any} user @param {string} [next] @param {{parentHash?: string|null}} [options] */
    create(user, next = '/', { parentHash = null } = {}) {
      const current = validateUsers({ version: 1, users: [user] }).users[0];
      if (!(parentHash === null || typeof parentHash === 'string' && HASH_PATTERN.test(parentHash))) throw new Error('Invalid parent session identity.');
      if (!current.enabled || !validHandoffNext(next)) throw new Error('Cannot create a login handoff for this destination or account.');
      const createdAt = now(), expiresAt = createdAt + ttlMs;
      if (!validTime(createdAt) || !validTime(expiresAt)) throw new Error('Invalid login handoff time.');
      const registry = read();
      registry.handoffs = registry.handoffs.filter(handoff => handoff.expiresAt > createdAt);
      if (registry.handoffs.length >= 10000) throw new Error('Login handoff capacity reached.');
      const ticket = randomBytes(32).toString('base64url');
      registry.handoffs.push({ tokenHash: hashTicket(ticket), authorityHash: accountAuthorityHash(current), userId: current.id, next, parentHash, createdAt, expiresAt });
      write(registry);
      return { ticket, expiresAt, userId: current.id };
    },
    consume(ticket, targetUserId, accounts) {
      if (typeof ticket !== 'string' || !TICKET_PATTERN.test(ticket) || !validUserId(targetUserId)) return null;
      const wanted = hashTicket(ticket), registry = read();
      const handoff = registry.handoffs.find(entry => equalHashes(entry.tokenHash, wanted));
      // A request on a different user's origin may not invalidate their ticket.
      if (!handoff || handoff.userId !== targetUserId) return null;
      const user = accounts.getById(handoff.userId);
      const valid = handoff.expiresAt > now() && user?.enabled && equalHashes(accountAuthorityHash(user), handoff.authorityHash);
      registry.handoffs = registry.handoffs.filter(entry => entry !== handoff);
      // Invalid authority is burned too: a later manual re-enable must not
      // revive a transfer that already failed. A write failure never admits.
      write(registry);
      return valid ? { user, next: handoff.next, parentHash: handoff.parentHash } : null;
    },
  };
}
