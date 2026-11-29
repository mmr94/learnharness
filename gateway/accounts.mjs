import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const MAX_BYTES = 4 * 1024 * 1024;
const PARAMETERS = Object.freeze({ N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
const HASH_PATTERN = /^scrypt\$65536\$8\$1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{86})$/;
const RESERVED = new Set(['__proto__', 'prototype', 'constructor']);
export const USERS_VERSION = 1;

function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function ownKeys(value, names) { return names.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => names.includes(key)); }
export function validUserId(value) { return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value) && !RESERVED.has(value); }
export function normalizeUsername(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}
export function validUsername(value) {
  return typeof value === 'string' && value === normalizeUsername(value) && /^[a-z0-9][a-z0-9._-]{1,63}$/.test(value) && !RESERVED.has(value);
}
export function validUpstreamPort(value) { return Number.isSafeInteger(value) && (value === 4109 || value >= 4200 && value <= 4299); }
function validVersion(value) { return Number.isSafeInteger(value) && value > 0; }
function decodeHash(encoded) {
  if (typeof encoded !== 'string') return null;
  const match = HASH_PATTERN.exec(encoded);
  if (!match) return null;
  const salt = Buffer.from(match[1], 'base64url');
  const hash = Buffer.from(match[2], 'base64url');
  if (salt.length !== 16 || hash.length !== 64 || salt.toString('base64url') !== match[1] || hash.toString('base64url') !== match[2]) return null;
  return { salt, hash };
}
export function validateUsers(value) {
  if (!record(value) || !ownKeys(value, ['version', 'users']) || value.version !== USERS_VERSION || !Array.isArray(value.users) || value.users.length > 100) throw new Error('Invalid users registry.');
  const ids = new Set(), names = new Set(), ports = new Set();
  for (const user of value.users) {
    if (!record(user) || !ownKeys(user, ['id', 'username', 'passwordHash', 'enabled', 'sessionVersion', 'upstreamPort']) || !validUserId(user.id) || !validUsername(user.username) || !decodeHash(user.passwordHash) || typeof user.enabled !== 'boolean' || !validVersion(user.sessionVersion) || !validUpstreamPort(user.upstreamPort)) throw new Error('Invalid user record.');
    if (ids.has(user.id) || names.has(user.username) || ports.has(user.upstreamPort)) throw new Error('Duplicate user identity or runtime port.');
    ids.add(user.id); names.add(user.username); ports.add(user.upstreamPort);
  }
  return structuredClone(value);
}

/** Read only a private regular file, through the opened descriptor (no symlink). */
export function readPrivateJson(file, { allowMissing = false, empty, requirePrivateMode = true } = {}) {
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const info = fs.fstatSync(descriptor);
    if (!info.isFile() || info.size > MAX_BYTES || requirePrivateMode && process.platform !== 'win32' && (info.mode & 0o077) !== 0) throw new Error('Private registry must be a regular owner-only file.');
    const bytes = fs.readFileSync(descriptor);
    if (bytes.length > MAX_BYTES) throw new Error('Private registry is too large.');
    try { return JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('Private registry is malformed.'); }
  } catch (error) {
    if (error?.code === 'ENOENT' && allowMissing) return structuredClone(empty);
    if (error?.code === 'ELOOP') throw new Error('Private registry cannot be a symlink.');
    throw error;
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

/** Replacements use an owner-only temporary in the same directory. */
export function writePrivateJson(file, value) {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { if (!fs.lstatSync(file).isFile()) throw new Error('Private registry cannot replace a non-regular file.'); }
  catch (error) { if (error?.code !== 'ENOENT') throw error; }
  const temporary = path.join(directory, `.${path.basename(file)}.${randomUUID()}.tmp`);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(temporary, file);
    if (process.platform !== 'win32') {
      const dir = fs.openSync(directory, 'r');
      try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
    }
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(temporary); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }
}

function passwordInput(password, creating = false) {
  if (typeof password !== 'string' || Buffer.byteLength(password) > 1024 || /[\0\r\n]/.test(password) || creating && password.length < 12) throw new Error('Password must contain 12–1024 characters without line breaks.');
}
export async function hashPassword(password) {
  passwordInput(password, true);
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 64, PARAMETERS);
  return `scrypt$65536$8$1$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}
const DUMMY = { salt: Buffer.alloc(16), hash: Buffer.alloc(64) };
export async function verifyPassword(password, encoded) {
  try { passwordInput(password); } catch { return false; }
  const parsed = decodeHash(encoded);
  const { salt, hash } = parsed ?? DUMMY;
  const actual = await derive(password, salt, 64, PARAMETERS);
  return timingSafeEqual(actual, hash) && parsed !== null;
}
function incrementVersion(user) {
  if (user.sessionVersion === Number.MAX_SAFE_INTEGER) throw new Error('User security version exhausted.');
  user.sessionVersion++;
}

/** Shared identity fingerprint also invalidates authority after a manual edit. */
export function accountAuthorityHash(user) {
  return createHash('sha256').update(JSON.stringify([user.id, user.username, user.passwordHash, user.enabled, user.sessionVersion, user.upstreamPort])).digest('hex');
}

/** Administrative changes and provisioning use the same exclusive file lock.
 * The caller may retain it across awaits; only the administrator CLI acquires
 * this lock, never ordinary authentication reads. */
export function acquireUsersLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  let descriptor;
  try { descriptor = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error?.code === 'EEXIST') throw new Error('Users registry is being modified. Retry after the other administrator finishes.');
    throw error;
  }
  const identity = fs.fstatSync(descriptor);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    fs.closeSync(descriptor);
    const current = fs.lstatSync(lock);
    if (current.dev !== identity.dev || current.ino !== identity.ino || !current.isFile()) throw new Error('Users registry lock changed during the operation.');
    fs.unlinkSync(lock);
  };
}

export function createAccountStore(file, options = {}) {
  const read = () => validateUsers(readPrivateJson(file, { ...options, empty: { version: USERS_VERSION, users: [] } }));
  function change(operation) {
    const release = acquireUsersLock(file);
    try {
      const next = read();
      const output = operation(next);
      writePrivateJson(file, validateUsers(next));
      return output;
    } finally { release(); }
  }
  const getById = id => read().users.find(user => user.id === id) ?? null;
  const findByUsername = username => read().users.find(user => user.username === normalizeUsername(username)) ?? null;
  return {
    file, read, getById, findByUsername,
    async authenticate(username, password) {
      const user = findByUsername(username);
      const verified = await verifyPassword(password, user?.passwordHash);
      if (!verified || !user?.enabled) return null;
      // Password derivation is asynchronous: a concurrent disable/password edit
      // must not admit a session using stale identity or authority.
      const current = getById(user.id);
      return current?.enabled && current.sessionVersion === user.sessionVersion && current.passwordHash === user.passwordHash && current.username === user.username ? current : null;
    },
    async add({ id, username, password, upstreamPort }) {
      const normalized = normalizeUsername(username);
      if (!validUserId(id) || !validUsername(normalized) || !validUpstreamPort(upstreamPort)) throw new Error('Invalid user identity or runtime port.');
      const passwordHash = await hashPassword(password);
      return change(next => {
        if (next.users.some(user => user.id === id || user.username === normalized || user.upstreamPort === upstreamPort)) throw new Error('User identity or runtime port already exists.');
        const user = { id, username: normalized, passwordHash, enabled: true, sessionVersion: 1, upstreamPort };
        next.users.push(user);
        return { id: user.id, username: user.username, enabled: user.enabled, sessionVersion: user.sessionVersion, upstreamPort: user.upstreamPort };
      });
    },
    async setPassword(id, password) {
      const passwordHash = await hashPassword(password);
      return change(next => {
        const user = next.users.find(entry => entry.id === id);
        if (!user) throw new Error('User does not exist.');
        user.passwordHash = passwordHash; incrementVersion(user);
        return { id: user.id, sessionVersion: user.sessionVersion };
      });
    },
    setEnabled(id, enabled) {
      if (typeof enabled !== 'boolean') throw new Error('Enabled must be a boolean.');
      return change(next => {
        const user = next.users.find(entry => entry.id === id);
        if (!user) throw new Error('User does not exist.');
        if (user.enabled !== enabled) { user.enabled = enabled; incrementVersion(user); }
        return { id: user.id, enabled: user.enabled, sessionVersion: user.sessionVersion };
      });
    },
    list() { return read().users.map(({ id, username, enabled, sessionVersion, upstreamPort }) => ({ id, username, enabled, sessionVersion, upstreamPort })); },
  };
}
