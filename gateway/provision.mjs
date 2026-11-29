#!/usr/bin/env node
/** Administrator-only runtime provisioning. This file is never a web endpoint
 * and the gateway process never receives a Docker socket or these privileges. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAccountStore, validUserId, validUsername, validUpstreamPort, hashPassword, writePrivateJson, acquireUsersLock, validateUsers } from './accounts.mjs';

export function provisionPlan({ id, username, port, root = '/var/www/learnharness' }) {
  if (!validUserId(id) || !/^[a-z0-9-]+$/.test(id) || !validUsername(username) || !validUpstreamPort(port) || id === 'owner' && port !== 4109 || id !== 'owner' && port === 4109) throw new Error('Invalid user identity or reserved runtime port.');
  if (root !== '/var/www/learnharness') throw new Error('Provisioning is restricted to the LearnHarness deployment root.');
  return { id, username, port, profile: id === 'owner' ? `${root}/profile` : `${root}/profiles/${id}`, usersFile: `${root}/accounts/users.json`, launch: `${root}/deploy/launch-user.sh`, stop: `${root}/deploy/stop-user.sh` };
}

export async function provisionUser(input, { run, readPassword } = {}) {
  const plan = provisionPlan(input);
  const store = createAccountStore(plan.usersFile, { allowMissing: true });
  if (typeof run !== 'function' || typeof readPassword !== 'function') throw new Error('Administrator adapters are required.');
  const passwordHash = await hashPassword(await readPassword());
  const release = acquireUsersLock(plan.usersFile);
  let launched = false;
  // Start and health-check before admitting the account. A failed runtime never
  // creates an enabled login. Account-file failure leaves data intact and stops
  // this new runtime, without deleting its profile or altering existing users.
  try {
    const current = store.read();
    if (current.users.some(user => user.id === plan.id || user.username === plan.username || user.upstreamPort === plan.port)) throw new Error('The users registry changed during provisioning.');
    await run(plan.launch, [plan.id, String(plan.port), plan.profile]);
    launched = true;
    current.users.push({ id: plan.id, username: plan.username, passwordHash, enabled: true, sessionVersion: 1, upstreamPort: plan.port });
    writePrivateJson(plan.usersFile, validateUsers(current));
  } catch (error) {
    if (launched) try { await run(plan.stop, [plan.id]); } catch { /* Preserve the original failure. */ }
    throw error;
  } finally {
    release();
  }
  return { id: plan.id, username: plan.username, upstreamPort: plan.port };
}

function runAdminScript(script, args) {
  return new Promise((resolve, reject) => {
    if (!fs.statSync(script).isFile()) { reject(new Error('Provisioning script is unavailable.')); return; }
    const child = spawn('sh', [script, ...args], { shell: false, stdio: ['ignore', 'inherit', 'inherit'] });
    child.once('error', () => reject(new Error('Could not start the runtime administrator command.')));
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Runtime provisioning failed; no account was admitted.')));
  });
}

async function main() {
  const [id, username, rawPort, ...rest] = process.argv.slice(2);
  if (!id || !username || !/^\d+$/.test(rawPort ?? '') || rest.length !== 1 || rest[0] !== '--password-stdin') {
    process.stderr.write('Usage: node gateway/provision.mjs id username port --password-stdin\nRun on the deployment server as its administrator. Password is read only from stdin.\n');
    process.exitCode = 1; return;
  }
  // Activation and account creation must see one release consistently. Hold
  // the deployment's host lock across runtime launch AND registry admission.
  // This command runs only on the administrator host, never in the gateway.
  if (process.env.LH_PROVISION_LOCKED !== '1') {
    await new Promise((resolve, reject) => {
      const child = spawn('flock', ['-x', '/var/www/learnharness/.release-update.lock', process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
        shell: false, stdio: 'inherit', env: { ...process.env, LH_PROVISION_LOCKED: '1' },
      });
      child.once('error', () => reject(new Error('The deployment release lock is unavailable.')));
      child.once('close', code => { process.exitCode = code ?? 1; resolve(); });
    });
    return;
  }
  const result = await provisionUser({ id, username, port: Number(rawPort) }, { run: runAdminScript, readPassword: async () => {
    let password = '';
    for await (const chunk of process.stdin) { password += chunk.toString('utf8'); if (Buffer.byteLength(password) > 1026) throw new Error('Password input is too large.'); }
    return password.replace(/\r?\n$/, '');
  } });
  process.stdout.write(`${result.id}: runtime healthy and account created.\n`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(() => { process.stderr.write('User provisioning failed. Existing profiles were not deleted.\n'); process.exitCode = 1; });
