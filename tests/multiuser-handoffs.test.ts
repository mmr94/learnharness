import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createAccountStore, hashPassword, writePrivateJson } from '../gateway/accounts.mjs';
import { createHandoffStore, validHandoffNext } from '../gateway/handoffs.mjs';

const PASSWORD = 'synthetic-handoff-password';
const HASH = await hashPassword(PASSWORD);
const user = (id = 'alpha', upstreamPort = 4200) => ({ id, username: id, passwordHash: HASH, enabled: true, sessionVersion: 1, upstreamPort });
function fixture(t: { after(fn: () => void): void }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-handoffs-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const accountsFile = path.join(directory, 'accounts', 'users.json');
  const file = path.join(directory, 'state', 'handoffs.json');
  writePrivateJson(accountsFile, { version: 1, users: [user(), user('beta', 4201)] });
  return { directory, accountsFile, file, accounts: createAccountStore(accountsFile) };
}

test('login handoff is a one-use, hashed transfer to the intended runtime and internal path', t => {
  const f = fixture(t), handoffs = createHandoffStore(f.file);
  const issued = handoffs.create(f.accounts.getById('alpha'), '/chat/example?tab=lesson#question');
  assert.equal(fs.readFileSync(f.file, 'utf8').includes(issued.ticket), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
  const admitted = handoffs.consume(issued.ticket, 'alpha', f.accounts);
  assert.equal(admitted?.user.id, 'alpha');
  assert.equal(admitted?.next, '/chat/example?tab=lesson#question');
  assert.equal(handoffs.consume(issued.ticket, 'alpha', f.accounts), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).handoffs, []);
});

test('a wrong runtime, unknown token and invalid target cannot consume another user transfer', t => {
  const f = fixture(t), handoffs = createHandoffStore(f.file);
  const issued = handoffs.create(f.accounts.getById('alpha'), '/');
  const bytes = fs.readFileSync(f.file);
  assert.equal(handoffs.consume(issued.ticket, 'beta', f.accounts), null);
  assert.equal(handoffs.consume(issued.ticket, '../alpha', f.accounts), null);
  assert.equal(handoffs.consume('x'.repeat(43), 'alpha', f.accounts), null);
  assert.equal(handoffs.consume('invalid', 'alpha', f.accounts), null);
  assert.deepEqual(fs.readFileSync(f.file), bytes);
  assert.equal(handoffs.consume(issued.ticket, 'alpha', f.accounts)?.user.id, 'alpha');
});

test('handoffs survive a gateway restart but expire at their exact deadline', t => {
  const f = fixture(t); let now = 10000;
  const issued = createHandoffStore(f.file, { now: () => now, ttlMs: 1000 }).create(f.accounts.getById('alpha'), '/');
  const restarted = createHandoffStore(f.file, { now: () => now, ttlMs: 1000 });
  now += 1000;
  assert.equal(restarted.consume(issued.ticket, 'alpha', f.accounts), null);
  assert.equal(restarted.consume(issued.ticket, 'alpha', f.accounts), null);
});

test('password changes, suspension and manual authority edits invalidate pending transfers', async t => {
  const f = fixture(t), handoffs = createHandoffStore(f.file);
  const passwordTicket = handoffs.create(f.accounts.getById('alpha'), '/');
  await f.accounts.setPassword('alpha', 'synthetic-updated-password');
  assert.equal(handoffs.consume(passwordTicket.ticket, 'alpha', f.accounts), null);
  const disabledTicket = handoffs.create(f.accounts.getById('alpha'), '/');
  f.accounts.setEnabled('alpha', false);
  assert.equal(handoffs.consume(disabledTicket.ticket, 'alpha', f.accounts), null);
  f.accounts.setEnabled('alpha', true);
  assert.equal(handoffs.consume(disabledTicket.ticket, 'alpha', f.accounts), null);
  const manualTicket = handoffs.create(f.accounts.getById('beta'), '/');
  const registry = f.accounts.read(); registry.users[1]!.username = 'renamed-beta';
  writePrivateJson(f.accountsFile, registry);
  assert.equal(handoffs.consume(manualTicket.ticket, 'beta', f.accounts), null);
});

test('external, protocol-relative, backslash and control-character destinations are refused', t => {
  const f = fixture(t), handoffs = createHandoffStore(f.file);
  for (const next of ['https://outside.invalid', '//outside.invalid', '/\\outside.invalid', '/\r\nlocation', 'javascript:alert(1)', '', 'chat/id', '/' + 'x'.repeat(2049)]) {
    assert.equal(validHandoffNext(next), false);
    assert.throws(() => handoffs.create(f.accounts.getById('alpha'), next), /destination/);
  }
  assert.equal(fs.existsSync(f.file), false);
  assert.equal(validHandoffNext('/chat/alpha?view=1'), true);
});

test('corrupt or permissive storage fails closed without overwriting it', t => {
  const f = fixture(t), handoffs = createHandoffStore(f.file);
  const issued = handoffs.create(f.accounts.getById('alpha'), '/');
  const broken = '{broken synthetic transfer file'; fs.writeFileSync(f.file, broken);
  assert.throws(() => handoffs.consume(issued.ticket, 'alpha', f.accounts), /malformed/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), broken);
  writePrivateJson(f.file, { version: 1, handoffs: [] });
  if (process.platform !== 'win32') {
    fs.chmodSync(f.file, 0o644);
    assert.throws(() => handoffs.create(f.accounts.getById('alpha'), '/'), /owner-only/);
    assert.throws(() => handoffs.consume(issued.ticket, 'alpha', f.accounts), /owner-only/);
  }
});

test('a durable removal failure never admits the ticket or alters its stored state', t => {
  const f = fixture(t), handoffs = createHandoffStore(f.file);
  const issued = handoffs.create(f.accounts.getById('alpha'), '/');
  const bytes = fs.readFileSync(f.file);
  const failure = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('synthetic commit failure'), { code: 'EIO' }); });
  assert.throws(() => handoffs.consume(issued.ticket, 'alpha', f.accounts), /synthetic commit failure/);
  assert.deepEqual(fs.readFileSync(f.file), bytes);
  assert.deepEqual(fs.readdirSync(path.dirname(f.file)), ['handoffs.json']);
  failure.mock.restore();
  assert.equal(handoffs.consume(issued.ticket, 'alpha', f.accounts)?.user.id, 'alpha', 'a transfer is admitted only when its consumption can be committed');
});

test('handoff conveys only the parent hash; admission revalidates its live parent after consumption', async t => {
  const { createSessionStore } = await import('../gateway/sessions.mjs');
  const f = fixture(t), handoffs = createHandoffStore(f.file);
  const sessions = createSessionStore(path.join(f.directory, 'state', 'sessions.json'));
  const portal = sessions.createSession(f.accounts.getById('alpha'));
  const parentHash = sessions.getSession(portal.token, f.accounts)!.session.id;
  const issued = handoffs.create(f.accounts.getById('alpha'), '/chat/prepared', { parentHash });
  assert.equal(fs.readFileSync(f.file, 'utf8').includes(portal.token), false);
  const transfer = handoffs.consume(issued.ticket, 'alpha', f.accounts)!;
  assert.equal(transfer.parentHash, parentHash);
  const child = sessions.createSession(transfer.user, { parentHash: transfer.parentHash });
  assert.equal(sessions.getSession(child.token, f.accounts)?.session.parentHash, parentHash);
  const pending = handoffs.create(f.accounts.getById('alpha'), '/', { parentHash });
  sessions.revokeFamilyByHash(parentHash);
  const consumedAfterRevocation = handoffs.consume(pending.ticket, 'alpha', f.accounts)!;
  assert.equal(consumedAfterRevocation.parentHash, parentHash);
  assert.throws(() => sessions.createSession(consumedAfterRevocation.user, { parentHash: consumedAfterRevocation.parentHash }), /Parent session/);
  assert.equal(handoffs.consume(pending.ticket, 'alpha', f.accounts), null);
});

test('direct handoffs remain independent and malformed parent identities are refused', t => {
  const f = fixture(t), handoffs = createHandoffStore(f.file);
  assert.throws(() => handoffs.create(f.accounts.getById('alpha'), '/', { parentHash: 'forged' }), /Invalid parent/);
  const issued = handoffs.create(f.accounts.getById('alpha'), '/');
  assert.equal(handoffs.consume(issued.ticket, 'alpha', f.accounts)?.parentHash, null);
});
