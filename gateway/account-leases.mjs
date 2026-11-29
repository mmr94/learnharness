import fs from 'node:fs';
import path from 'node:path';
import { accountAuthorityHash, validUserId, validateUsers, writePrivateJson } from './accounts.mjs';

export const ACCOUNT_LEASE_FILENAME = '.env.authority.json';
export const ACCOUNT_LEASE_TTL_MS = 30_000;
export const ACCOUNT_LEASE_REFRESH_MS = 5_000;

function privateDirectory(directory) {
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if (error?.code !== 'EEXIST') throw error; }
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
    throw new Error('Account authority directories must be private regular directories.');
  }
}

/** The parent is the administrator-owned state volume. Only this gateway may
 * write the lease root; runtimes receive one per-account subdirectory read-only.
 * No profile, provider credential, subscription, or plaintext account field is
 * copied to a lease. Removed accounts are never refreshed and expire naturally.
 */
export function createAccountLeasePublisher({ directory, accounts, now = Date.now, onError = () => {} }) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('An absolute account authority directory is required.');
  if (!accounts || typeof accounts.read !== 'function') throw new Error('An account registry is required.');
  const root = path.resolve(directory);
  fs.mkdirSync(path.dirname(root), { recursive: true, mode: 0o700 });
  privateDirectory(root);
  let timer;

  const refresh = () => {
    // Validate the entire fresh registry before writing any account. An invalid
    // replacement must not extend even the first previously valid lease.
    const registry = validateUsers(accounts.read());
    const issuedAt = now();
    if (!Number.isSafeInteger(issuedAt) || issuedAt < 0 || issuedAt > Number.MAX_SAFE_INTEGER - ACCOUNT_LEASE_TTL_MS) {
      throw new Error('Invalid account authority clock.');
    }
    privateDirectory(root);
    for (const user of registry.users) {
      if (!validUserId(user.id)) throw new Error('Invalid account authority identity.');
      const ownDirectory = path.join(root, user.id);
      privateDirectory(ownDirectory);
      const file = path.join(ownDirectory, ACCOUNT_LEASE_FILENAME);
      // writePrivateJson refuses symlink/non-regular targets, writes a fresh
      // owner-only temporary, then fsyncs and atomically replaces the file.
      writePrivateJson(file, {
        schemaVersion: 1,
        id: user.id,
        authorityHash: accountAuthorityHash(user),
        enabled: user.enabled,
        issuedAt,
        expiresAt: issuedAt + ACCOUNT_LEASE_TTL_MS,
      });
    }
    return registry.users.length;
  };

  return {
    directory: root,
    refresh,
    start() {
      if (timer) return;
      refresh();
      timer = setInterval(() => {
        try { refresh(); }
        catch { onError(); /* Existing leases expire; never renew from a cache. */ }
      }, ACCOUNT_LEASE_REFRESH_MS);
      timer.unref();
    },
    stop() { clearInterval(timer); timer = undefined; },
  };
}
