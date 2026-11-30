import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { acquireUsersLock, createAccountStore, hashPassword, validateUsers, verifyPassword, writePrivateJson } from '../gateway/accounts.mjs';
import { createSessionStore } from '../gateway/sessions.mjs';

const PASSWORD = 'synthetic-correct-password';
const WRONG = 'synthetic-incorrect-password';
const HASH = await hashPassword(PASSWORD);
const account = (id = 'alpha', upstreamPort = 4200) => ({ id, username: id, passwordHash: HASH, enabled: true, sessionVersion: 1, upstreamPort });
function fixture(t: { after(fn: () => void): void }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-accounts-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'accounts', 'users.json');
  const sessionsFile = path.join(directory, 'sessions', 'sessions.json');
  return { directory, file, sessionsFile, store: createAccountStore(file, { allowMissing: true }) };
}

test('scrypt uses a fresh salt, verifies without reversible passwords, and refuses unsafe input', async () => {
  const second = await hashPassword(PASSWORD);
  assert.notEqual(HASH, second);
  assert.match(HASH, /^scrypt\$65536\$8\$1\$/);
  assert.equal(HASH.includes(PASSWORD), false);
  assert.equal(await verifyPassword(PASSWORD, HASH), true);
  assert.equal(await verifyPassword(WRONG, HASH), false);
  assert.equal(await verifyPassword(PASSWORD, 'scrypt$1$1$1$invalid'), false);
  assert.equal(await verifyPassword(PASSWORD, undefined), false);
  await assert.rejects(hashPassword('short'), /12/);
  await assert.rejects(hashPassword('x'.repeat(1025)), /1024/);
});

test('registry validates identities, unique ports, exact keys and own properties', () => {
  const valid = { version: 1, users: [account()] };
  assert.deepEqual(validateUsers(valid), valid);
  for (const replacement of [
    { ...account(), id: '../other' }, { ...account(), id: 'bad_slug' }, { ...account(), id: '-leading' }, { ...account(), id: 'trailing-' }, { ...account(), id: 'a'.repeat(64) }, { ...account(), id: '__proto__' },
    { ...account(), username: ' MixedCase ' }, { ...account(), upstreamPort: 22 },
    { ...account(), upstreamPort: 4210.5 }, { ...account(), enabled: 'yes' },
    { ...account(), sessionVersion: 0 }, { ...account(), passwordHash: 'plain-secret' },
    { ...account(), url: 'http://attacker.invalid' },
    Object.create(account()),
  ]) assert.throws(() => validateUsers({ version: 1, users: [replacement] }), /Invalid/);
  for (const duplicate of [account('beta', 4200), { ...account('beta', 4201), username: 'alpha' }, { ...account('alpha', 4201), username: 'beta' }]) {
    assert.throws(() => validateUsers({ version: 1, users: [account(), duplicate] }), /Duplicate/);
  }
  assert.throws(() => validateUsers(Object.create(valid)), /Invalid/);
  assert.throws(() => validateUsers(JSON.parse('{"version":1,"users":[],"__proto__":{}}')), /Invalid/);
});

test('account mutations persist owner-only files, refuse replacement and never return password hashes', async t => {
  const f = fixture(t);
  const added = await f.store.add({ id: 'owner', username: 'Owner', password: PASSWORD, upstreamPort: 4109 });
  assert.equal(added.username, 'owner');
  assert.equal('passwordHash' in added, false);
  assert.equal(fs.readFileSync(f.file, 'utf8').includes(PASSWORD), false);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(f.file)).mode & 0o777, 0o700);
  }
  assert.deepEqual(createAccountStore(f.file).list(), f.store.list());
  assert.equal('passwordHash' in f.store.list()[0]!, false);
  const bytes = fs.readFileSync(f.file);
  await assert.rejects(f.store.add({ id: 'other', username: 'owner', password: PASSWORD, upstreamPort: 4201 }), /already exists/);
  assert.deepEqual(fs.readFileSync(f.file), bytes);
  assert.deepEqual(fs.readdirSync(path.dirname(f.file)), ['users.json']);
});

test('malformed, missing, permissive, oversized and symlink registries fail closed without overwrite', t => {
  const f = fixture(t);
  assert.throws(() => createAccountStore(f.file).read(), /ENOENT/);
  fs.mkdirSync(path.dirname(f.file), { mode: 0o700 });
  fs.writeFileSync(f.file, '{broken synthetic data', { mode: 0o600 });
  const before = fs.readFileSync(f.file);
  assert.throws(() => f.store.read(), /malformed/);
  assert.deepEqual(fs.readFileSync(f.file), before);
  fs.writeFileSync(f.file, JSON.stringify({ version: 1, users: [account()] }));
  if (process.platform !== 'win32') {
    fs.chmodSync(f.file, 0o644);
    assert.throws(() => f.store.read(), /owner-only/);
    fs.chmodSync(f.file, 0o600);
  }
  fs.writeFileSync(f.file, ' '.repeat(4 * 1024 * 1024 + 1));
  assert.throws(() => f.store.read(), /owner-only|too large/);
  const link = path.join(f.directory, 'link.json');
  fs.symlinkSync(f.file, link);
  assert.throws(() => createAccountStore(link).read(), /symlink|ELOOP/);
});

test('manual file replacement is observed and password or disable changes invalidate account authority', async t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account()] });
  assert.equal((await f.store.authenticate('ALPHA', PASSWORD))?.id, 'alpha');
  assert.equal(await f.store.authenticate('alpha', WRONG), null);
  assert.equal(await f.store.authenticate('unknown', PASSWORD), null);
  const replacement = { ...account(), username: 'renamed', sessionVersion: 2 };
  writePrivateJson(f.file, { version: 1, users: [replacement] });
  assert.equal(f.store.findByUsername('alpha'), null);
  assert.equal((await f.store.authenticate('renamed', PASSWORD))?.id, 'alpha');
  f.store.setEnabled('alpha', false);
  assert.equal(await f.store.authenticate('renamed', PASSWORD), null);
  const version = f.store.getById('alpha')!.sessionVersion;
  f.store.setEnabled('alpha', true);
  assert.equal(f.store.getById('alpha')!.sessionVersion, version + 1);
  await f.store.setPassword('alpha', WRONG);
  assert.equal(await f.store.authenticate('renamed', PASSWORD), null);
  assert.equal((await f.store.authenticate('renamed', WRONG))?.id, 'alpha');
});

test('disable during asynchronous password derivation cannot admit a stale account', async t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account()] });
  const pending = f.store.authenticate('alpha', PASSWORD);
  f.store.setEnabled('alpha', false);
  assert.equal(await pending, null);
});

test('an administrator lock refuses concurrent writes without replacing registry bytes', async t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account()] });
  fs.writeFileSync(`${f.file}.lock`, '', { mode: 0o600 });
  const bytes = fs.readFileSync(f.file);
  assert.throws(() => f.store.setEnabled('alpha', false), /being modified/);
  await assert.rejects(f.store.setPassword('alpha', WRONG), /being modified/);
  assert.deepEqual(fs.readFileSync(f.file), bytes);
});

test('sessions persist hashes only, reload after restart and remain attached to their own account', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account(), account('beta', 4201)] });
  const now = 100000;
  const sessions = createSessionStore(f.sessionsFile, { now: () => now, ttlMs: 1000 });
  const a = sessions.createSession(f.store.getById('alpha'));
  const b = sessions.createSession(f.store.getById('beta'));
  assert.notEqual(a.token, b.token);
  assert.equal(fs.readFileSync(f.sessionsFile, 'utf8').includes(a.token), false);
  const restarted = createSessionStore(f.sessionsFile, { now: () => now, ttlMs: 1000 });
  assert.equal(restarted.getSession(a.token, f.store)?.user.id, 'alpha');
  assert.equal(restarted.getSession(b.token, f.store)?.user.id, 'beta');
  assert.equal(restarted.getSession('unknown', f.store), null);
  assert.equal(restarted.getSession('x'.repeat(43), f.store), null);
  assert.equal(restarted.revokeSession(a.token), true);
  assert.equal(restarted.getSession(a.token, f.store), null);
  assert.equal(restarted.renewSession(a.token, f.store), null);
  assert.equal(restarted.getSession(b.token, f.store)?.user.id, 'beta');
  if (process.platform !== 'win32') assert.equal(fs.statSync(f.sessionsFile).mode & 0o777, 0o600);
});

test('expiration, security-version changes and disabled users immediately invalidate sessions', async t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account(), account('beta', 4201)] });
  let time = 100000;
  const sessions = createSessionStore(f.sessionsFile, { now: () => time, ttlMs: 1000 });
  const a = sessions.createSession(f.store.getById('alpha'));
  const b = sessions.createSession(f.store.getById('beta'));
  await f.store.setPassword('alpha', WRONG);
  assert.equal(sessions.getSession(a.token, f.store), null);
  assert.equal(sessions.renewSession(a.token, f.store), null);
  assert.equal(sessions.getSession(b.token, f.store)?.user.id, 'beta');
  f.store.setEnabled('beta', false);
  assert.equal(sessions.getSession(b.token, f.store), null);
  assert.equal(sessions.renewSession(b.token, f.store), null);
  f.store.setEnabled('beta', true);
  assert.equal(sessions.getSession(b.token, f.store), null);
  const fresh = sessions.createSession(f.store.getById('beta'));
  time += 1000;
  assert.equal(sessions.getSession(fresh.token, f.store), null);
});

test('only live legacy sessions migrate and their sliding deadlines survive a restart', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account()] });
  const hour = 60 * 60 * 1000, day = 24 * hour, year = 365 * day;
  let time = 100000;
  const now = () => time;
  const user = f.store.getById('alpha');
  const legacy = createSessionStore(f.sessionsFile, { now, ttlMs: 12 * hour });
  const idle = legacy.createSession(user);
  const portal = legacy.createSession(user);
  const portalId = legacy.getSession(portal.token, f.store)!.session.id;
  const child = legacy.createSession(user, { parentHash: portalId });
  const sibling = legacy.createSession(user, { parentHash: portalId });
  const current = createSessionStore(f.sessionsFile, { now });

  time += hour;
  assert.equal(current.getSession(child.token, f.store)?.session.expiresAt, child.expiresAt);
  const migratedExpiry = time + year;
  assert.equal(current.renewSession(child.token, f.store)?.session.expiresAt, migratedExpiry);
  assert.equal(current.getSession(portal.token, f.store)?.session.expiresAt, migratedExpiry);
  assert.equal(current.getSession(sibling.token, f.store)?.session.expiresAt, sibling.expiresAt);
  const inode = fs.statSync(f.sessionsFile).ino;
  time = idle.expiresAt;
  assert.equal(current.renewSession(idle.token, f.store), null);
  assert.equal(current.renewSession(sibling.token, f.store), null);
  assert.equal(current.renewSession(child.token, f.store)?.session.expiresAt, migratedExpiry);
  assert.equal(fs.statSync(f.sessionsFile).ino, inode);

  time = migratedExpiry - day;
  const restarted = createSessionStore(f.sessionsFile, { now });
  assert.equal(restarted.getSession(child.token, f.store)?.session.expiresAt, migratedExpiry);
  const renewedExpiry = time + year;
  assert.equal(restarted.renewSession(child.token, f.store)?.session.expiresAt, renewedExpiry);
  time = migratedExpiry;
  assert.equal(restarted.getSession(child.token, f.store)?.session.expiresAt, renewedExpiry);
  assert.equal(restarted.getSession(portal.token, f.store)?.session.expiresAt, renewedExpiry);
  time = renewedExpiry;
  assert.equal(restarted.renewSession(child.token, f.store), null);
  assert.equal(restarted.renewSession(portal.token, f.store), null);
});

test('revoking one user preserves other sessions; corrupt session storage is never reset silently', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account(), account('beta', 4201)] });
  const sessions = createSessionStore(f.sessionsFile);
  const a = sessions.createSession(f.store.getById('alpha'));
  const b = sessions.createSession(f.store.getById('beta'));
  assert.equal(sessions.revokeUser('alpha'), 1);
  assert.equal(sessions.getSession(a.token, f.store), null);
  assert.equal(sessions.getSession(b.token, f.store)?.user.id, 'beta');
  fs.writeFileSync(f.sessionsFile, '{broken synthetic registry');
  assert.throws(() => sessions.getSession(b.token, f.store), /malformed/);
  assert.equal(fs.readFileSync(f.sessionsFile, 'utf8'), '{broken synthetic registry');
});

test('CLI consumes a password only through stdin and emits summaries without password or hash', t => {
  const f = fixture(t);
  const cli = path.resolve('gateway/cli.mjs');
  const created = spawnSync(process.execPath, [cli, 'add', '--file', f.file, '--id', 'alpha', '--username', 'Alpha', '--port', '4200', '--password-stdin'], { input: PASSWORD + '\n', encoding: 'utf8' });
  assert.equal(created.status, 0, created.stderr);
  assert.equal(created.stdout.trim(), 'alpha: created');
  assert.equal((created.stdout + created.stderr).includes(PASSWORD), false);
  assert.equal((created.stdout + created.stderr).includes('scrypt$'), false);
  const listing = spawnSync(process.execPath, [cli, 'list', '--file', f.file], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  assert.deepEqual(JSON.parse(listing.stdout), f.store.list());
  assert.equal(listing.stdout.includes('password'), false);
  const refused = spawnSync(process.execPath, [cli, 'set-password', '--file', f.file, '--id', 'alpha', '--password', PASSWORD], { encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.equal((refused.stdout + refused.stderr).includes(PASSWORD), false);
});


test('manual authority edits revoke old sessions even when the administrator forgets to bump sessionVersion', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account()] });
  const sessions = createSessionStore(f.sessionsFile);
  const issued = sessions.createSession(f.store.getById('alpha'));
  writePrivateJson(f.file, { version: 1, users: [{ ...account(), username: 'renamed' }] });
  assert.equal(sessions.getSession(issued.token, f.store), null);
  const second = sessions.createSession(f.store.getById('alpha'));
  writePrivateJson(f.file, { version: 1, users: [{ ...account(), username: 'renamed', upstreamPort: 4202 }] });
  assert.equal(sessions.getSession(second.token, f.store), null);
});


test('provisioning may hold the shared administrative lock across awaits and release it idempotently', async t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account()] });
  const release = acquireUsersLock(f.file);
  await new Promise(resolve => setImmediate(resolve));
  assert.throws(() => f.store.setEnabled('alpha', false), /being modified/);
  assert.throws(() => acquireUsersLock(f.file), /being modified/);
  assert.equal(f.store.getById('alpha')?.enabled, true, 'authentication reads still use committed records');
  release(); release();
  f.store.setEnabled('alpha', false);
  assert.equal(f.store.getById('alpha')?.enabled, false);
});

test('portal children are bound to one live root session and cannot outlive its deadline', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account(), account('beta', 4201)] });
  let time = 100000;
  const sessions = createSessionStore(f.sessionsFile, { now: () => time, ttlMs: 1000 });
  const parent = sessions.createSession(f.store.getById('alpha'));
  const parentState = sessions.getSession(parent.token, f.store)!;
  assert.equal(parentState.session.parentHash, null);
  time += 500;
  const child = sessions.createSession(f.store.getById('alpha'), { parentHash: parentState.session.id });
  assert.equal(child.parentHash, parentState.session.id);
  assert.equal(child.expiresAt, parent.expiresAt);
  assert.equal(sessions.getSession(child.token, f.store)?.session.parentHash, parentState.session.id);
  assert.throws(() => sessions.createSession(f.store.getById('beta'), { parentHash: parentState.session.id }), /Parent session/);
  assert.throws(() => sessions.createSession(f.store.getById('alpha'), { parentHash: sessions.getSession(child.token, f.store)!.session.id }), /Parent session/);
  assert.throws(() => sessions.createSession(f.store.getById('alpha'), { parentHash: 'a'.repeat(64) }), /Parent session/);
  assert.throws(() => sessions.createSession(f.store.getById('alpha'), { parentHash: 'forged' }), /Invalid parent/);
  time = parent.expiresAt;
  assert.equal(sessions.getSession(parent.token, f.store), null);
  assert.equal(sessions.getSession(child.token, f.store), null);
  assert.throws(() => sessions.createSession(f.store.getById('alpha'), { parentHash: parentState.session.id }), /Parent session/);
});

test('revoking a root invalidates its children while independent roots and another account survive', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account(), account('beta', 4201)] });
  const sessions = createSessionStore(f.sessionsFile);
  const portal = sessions.createSession(f.store.getById('alpha'));
  const portalId = sessions.getSession(portal.token, f.store)!.session.id;
  const child = sessions.createSession(f.store.getById('alpha'), { parentHash: portalId });
  const independent = sessions.createSession(f.store.getById('alpha'));
  const beta = sessions.createSession(f.store.getById('beta'));
  assert.equal(sessions.revokeSession(portal.token), true);
  assert.equal(sessions.getSession(child.token, f.store), null);
  assert.equal(sessions.renewSession(child.token, f.store), null);
  assert.equal(sessions.getSession(independent.token, f.store)?.user.id, 'alpha');
  assert.equal(sessions.getSession(beta.token, f.store)?.user.id, 'beta');
});

test('family revocation removes only the root and directly linked children', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account(), account('beta', 4201)] });
  const sessions = createSessionStore(f.sessionsFile);
  const portal = sessions.createSession(f.store.getById('alpha'));
  const portalId = sessions.getSession(portal.token, f.store)!.session.id;
  const first = sessions.createSession(f.store.getById('alpha'), { parentHash: portalId });
  const second = sessions.createSession(f.store.getById('alpha'), { parentHash: portalId });
  const independent = sessions.createSession(f.store.getById('alpha'));
  const beta = sessions.createSession(f.store.getById('beta'));
  assert.equal(sessions.revokeFamilyByHash('unsafe'), false);
  assert.equal(sessions.revokeFamilyByHash(portalId), true);
  assert.equal(sessions.revokeFamilyByHash(portalId), false);
  for (const issued of [portal, first, second]) assert.equal(sessions.getSession(issued.token, f.store), null);
  assert.equal(sessions.getSession(independent.token, f.store)?.user.id, 'alpha');
  assert.equal(sessions.getSession(beta.token, f.store)?.user.id, 'beta');
  assert.equal(JSON.parse(fs.readFileSync(f.sessionsFile, 'utf8')).sessions.length, 2);
});

test('a changed account authority invalidates the entire root-child chain', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account()] });
  const sessions = createSessionStore(f.sessionsFile);
  const portal = sessions.createSession(f.store.getById('alpha'));
  const rootId = sessions.getSession(portal.token, f.store)!.session.id;
  const child = sessions.createSession(f.store.getById('alpha'), { parentHash: rootId });
  const changed = f.store.read(); changed.users[0]!.username = 'renamed-alpha';
  writePrivateJson(f.file, changed);
  assert.equal(sessions.getSession(portal.token, f.store), null);
  assert.equal(sessions.getSession(child.token, f.store), null);
  assert.throws(() => sessions.createSession(f.store.getById('alpha'), { parentHash: rootId }), /Parent session/);
});


test('the session registry rejects child-as-parent, cycles and cross-account authority links', t => {
  const f = fixture(t);
  writePrivateJson(f.file, { version: 1, users: [account(), account('beta', 4201)] });
  const sessions = createSessionStore(f.sessionsFile);
  const root = sessions.createSession(f.store.getById('alpha'));
  const rootId = sessions.getSession(root.token, f.store)!.session.id;
  const child = sessions.createSession(f.store.getById('alpha'), { parentHash: rootId });
  const childId = sessions.getSession(child.token, f.store)!.session.id;
  const other = sessions.createSession(f.store.getById('beta'));
  const otherId = sessions.getSession(other.token, f.store)!.session.id;
  const committed = JSON.parse(fs.readFileSync(f.sessionsFile, 'utf8'));
  for (const mutate of [
    (state: typeof committed) => { state.sessions[0].parentHash = childId; },
    (state: typeof committed) => { state.sessions[1].parentHash = otherId; },
    (state: typeof committed) => { state.sessions[1].parentHash = childId; },
    (state: typeof committed) => { state.sessions[1].expiresAt = state.sessions[0].expiresAt + 1; },
  ]) {
    const invalid = structuredClone(committed); mutate(invalid);
    writePrivateJson(f.sessionsFile, invalid);
    assert.throws(() => sessions.getSession(child.token, f.store), /Invalid.*session/);
  }
  writePrivateJson(f.sessionsFile, committed);
  assert.equal(sessions.getSession(child.token, f.store)?.user.id, 'alpha');
});
