import http from 'node:http';
import { isIP } from 'node:net';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transform } from 'node:stream';
import manifest from '../app/manifest.ts';
import { createAccountStore } from './accounts.mjs';
import { createSessionStore } from './sessions.mjs';
import { createHandoffStore } from './handoffs.mjs';
import { createAccountLeasePublisher } from './account-leases.mjs';
import { renderLogin, renderAccount, renderLogoutPage, renderHandoff, safeInternalNext } from './ui.mjs';

const SESSION_COOKIE = '__Host-lh-session';
const PORTAL_COOKIE = '__Host-lh-portal';
const LOGIN_COOKIE = '__Host-lh-login';
const MAX_AUTH_BODY = 16 * 1024;
const MAX_PROXY_BODY = 32 * 1024 * 1024;
const TRUSTED_WORKER_PATH = '/learning-sw.js';
const MAX_WORKER_BYTES = 256 * 1024;
const PUBLIC_ASSETS = new Map([
  ['/icons/icon-192.png', 'image/png'],
  ['/icons/icon-512.png', 'image/png'],
  ['/icons/apple-touch-icon.png', 'image/png'],
]);
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const opaque = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const equal = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const parseCookies = value => {
  const result = Object.create(null);
  for (const item of String(value ?? '').split(';')) {
    const at = item.indexOf('=');
    if (at < 1) continue;
    const name = item.slice(0, at).trim(), content = item.slice(at + 1).trim();
    if (Object.hasOwn(result, name)) result[name] = undefined;
    else result[name] = content;
  }
  return result;
};
const localeOf = (url, cookies) => url.searchParams.get('lang') === 'en' ? 'en' : url.searchParams.get('lang') === 'fr' ? 'fr' : cookies['lh-locale'] === 'en' ? 'en' : 'fr';
const message = (locale, en, fr) => locale === 'fr' ? fr : en;

export function isAllowedBackendPort(port) {
  return Number.isInteger(port) && (port === 4109 || port >= 4200 && port <= 4299);
}

/** The account registry supplies only a port in a fixed loopback range. Never
 * resolve a client-provided URL, hostname, user id, or filesystem path. */
export function backendTarget(user) {
  if (!isAllowedBackendPort(user?.upstreamPort)) throw new Error('Invalid runtime target.');
  return { hostname: '127.0.0.1', port: user.upstreamPort };
}

export function createLoginLimiter({ now = Date.now, windowMs = 60_000, perAccount = 10, perAddress = 30, maxEntries = 5_000 } = {}) {
  const entries = new Map();
  function admit(key, maximum, time) {
    const current = entries.get(key);
    if (current && time - current.start < windowMs) {
      if (current.count >= maximum) return false;
      current.count++; return true;
    }
    if (entries.size >= maxEntries) {
      for (const [name, entry] of entries) if (time - entry.start >= windowMs) entries.delete(name);
      if (entries.size >= maxEntries) return false;
    }
    entries.set(key, { start: time, count: 1 }); return true;
  }
  return {
    allow(address, username) {
      const time = now();
      return admit(`ip:${address}`, perAddress, time) && admit(`account:${String(username).trim().slice(0, 128).toLowerCase()}`, perAccount, time);
    },
    get size() { return entries.size; },
  };
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/x-www-form-urlencoded') {
      reject(Object.assign(new Error('Expected a form.'), { status: 415 })); return;
    }
    const chunks = []; let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_AUTH_BODY) { reject(Object.assign(new Error('Form too large.'), { status: 413 })); req.resume(); }
      else chunks.push(chunk);
    });
    req.once('error', reject);
    req.once('end', () => {
      if (size > MAX_AUTH_BODY) return;
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      for (const name of ['username', 'password', 'csrfToken', 'next', 'lang', 'ticket']) if (form.getAll(name).length > 1) {
        reject(Object.assign(new Error('Duplicate form field.'), { status: 400 })); return;
      }
      resolve(form);
    });
  });
}

function sensitiveHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Origin-Agent-Cluster', '?1');
}

export function accountHostContext(host, centralOrigin) {
  if (typeof host !== 'string') return null;
  let addressed;
  try { addressed = new URL(`${centralOrigin.protocol}//${host}`); } catch { return null; }
  if (addressed.username || addressed.password || addressed.pathname !== '/' || addressed.search || addressed.hash || addressed.port !== centralOrigin.port) return null;
  if (addressed.host === centralOrigin.host) return { userId: null, origin: centralOrigin.origin, host: centralOrigin.host };
  const suffix = `.${centralOrigin.hostname}`;
  if (!addressed.hostname.endsWith(suffix)) return null;
  const userId = addressed.hostname.slice(0, -suffix.length);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(userId)) return null;
  return { userId, origin: addressed.origin, host: addressed.host };
}

function csrfForSession(token) { return createHmac('sha256', token).update('learnharness:logout').digest('base64url'); }

function authCookie(name, value, maxAge, secure) {
  // __Host- requires HTTPS, Path=/ and no Domain. Non-secure mode exists only
  // for loopback integration tests; production configuration rejects it.
  const key = secure ? name : name.replace('__Host-', '');
  return `${key}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAge))}${secure ? '; Secure' : ''}`;
}

function privateCookie(cookies, name, secure) { return cookies[secure ? name : name.replace('__Host-', '')]; }

async function readTrustedWorker(publicDirectory) {
  const file = await open(path.join(publicDirectory, TRUSTED_WORKER_PATH.slice(1)), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0 || info.size > MAX_WORKER_BYTES) throw new Error('Invalid trusted worker asset.');
    const bytes = await file.readFile();
    if (bytes.length === 0 || bytes.length > MAX_WORKER_BYTES) throw new Error('Invalid trusted worker asset.');
    return bytes;
  } finally { await file.close(); }
}

export async function createGateway(options) {
  const origin = new URL(options.publicOrigin);
  const secure = origin.protocol === 'https:';
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash || !secure && !(options.allowInsecureLoopback && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))) {
    throw new Error('An HTTPS public origin is required.');
  }
  const accounts = options.accounts ?? createAccountStore(options.usersFile);
  const now = options.now ?? Date.now;
  const sessions = options.sessions ?? createSessionStore(options.sessionsFile, { now });
  const handoffs = options.handoffs ?? createHandoffStore(options.handoffsFile ?? path.join(path.dirname(options.sessionsFile), 'handoffs.json'));
  accounts.read(); // Refuse malformed/missing account configuration before listening.
  const limiter = options.limiter ?? createLoginLimiter();
  const publicDirectory = options.publicDirectory ?? fileURLToPath(new URL('../public/', import.meta.url));
  const intervalMs = options.sessionRecheckMs ?? 5_000;
  const maxPasswordChecks = options.maxPasswordChecks ?? 2;
  if (!Number.isInteger(maxPasswordChecks) || maxPasswordChecks < 1 || maxPasswordChecks > 4) throw new Error('Invalid password admission bound.');
  const maxActivePerAccount = options.maxActivePerAccount ?? 64;
  const maxActiveRequests = options.maxActiveRequests ?? 256;
  if (![maxActivePerAccount, maxActiveRequests].every(value => Number.isInteger(value) && value > 0 && value <= 4096)) throw new Error('Invalid proxy admission bound.');
  const accountLeases = createAccountLeasePublisher({
    directory: options.accountStatusDirectory ?? path.resolve(path.dirname(options.sessionsFile), 'account-status'),
    accounts,
  });
  accountLeases.start();
  let passwordChecks = 0;
  const active = new Set();
  const closeSessionHash = hash => {
    for (const stream of active) if (stream.sessionHash === hash || stream.parentHash === hash) { stream.upstream.destroy(); stream.response.destroy(); active.delete(stream); }
  };
  const closeSession = token => closeSessionHash(digest(token));
  const timer = setInterval(() => {
    // Tabs may share one session across several streams. Check each distinct
    // session once per tick without retaining authorization between ticks.
    const checked = new Map();
    for (const stream of active) {
      let allowed = checked.get(stream.sessionHash);
      if (allowed === undefined) {
        try { allowed = Boolean(sessions.getSession(stream.token, accounts)); } catch { allowed = false; }
        checked.set(stream.sessionHash, allowed);
      }
      if (allowed) continue;
      stream.upstream.destroy(); stream.response.destroy(); active.delete(stream);
    }
  }, intervalMs);
  timer.unref();

  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, async (req, res) => {
    sensitiveHeaders(res);
    const sendJson = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    const sendHtml = (status, html, nonce, formOrigin) => {
      // Native navigation forms derive their Origin header from the document's
      // referrer policy. no-referrer turns that Origin into "null", including
      // a same-origin login. Keep the origin for CSRF validation and central
      // same-site handoffs, while never exposing a path/query to another site.
      res.setHeader('Referrer-Policy', 'strict-origin');
      res.setHeader('Content-Security-Policy', `default-src 'none'; img-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'${formOrigin ? ` ${formOrigin}` : ''}; base-uri 'none'; frame-ancestors 'none'`);
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html);
    };
    const redirect = target => { res.writeHead(303, { Location: target }); res.end(); };
    const sessionCookie = (name, token, expiresAt) => authCookie(name, token, (expiresAt - now()) / 1000, secure);
    const renew = (token, authenticated) => {
      if (!authenticated.renewalDue) return authenticated.session.expiresAt;
      const identity = sessions.renewSession(token, accounts);
      if (!identity) throw Object.assign(new Error('Session is unavailable.'), { status: 401 });
      return identity.session.expiresAt;
    };
    const refreshCookie = (name, token, expiresAt) => res.appendHeader('Set-Cookie', sessionCookie(name, token, expiresAt));
    try {
      if (req.url === '/auth/health' && req.method === 'GET' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) { sendJson(200, { ok: true }); return; }
      // A direct request cannot choose another authority through an absolute URL
      // or duplicate Host/Origin headers. Forwarded headers are never auth input.
      const countHeader = name => req.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === name).length;
      const addressed = accountHostContext(req.headers.host, origin);
      if (!addressed || countHeader('host') !== 1 || countHeader('origin') > 1) { sendJson(403, { error: 'Invalid request host.' }); return; }
      const requestOrigin = addressed.origin;
      const url = new URL(req.url ?? '/', requestOrigin);
      if (url.origin !== requestOrigin || /[\x00-\x1f\x7f\\]/.test(req.url ?? '')) { sendJson(400, { error: 'Invalid request target.' }); return; }
      // Only one exact, gateway-owned script may register an origin-wide
      // worker. Runtime/plugin scripts never enter this exception, including
      // query, encoded and dot-segment aliases of the trusted path.
      const trustedWorker = req.url === TRUSTED_WORKER_PATH && url.pathname === TRUSTED_WORKER_PATH && (req.method === 'GET' || req.method === 'HEAD');
      const serviceWorkerHeader = req.headers['service-worker'];
      const workerRequest = serviceWorkerHeader !== undefined || String(req.headers['sec-fetch-dest'] ?? '').toLowerCase() === 'serviceworker';
      if (workerRequest && (!trustedWorker || serviceWorkerHeader !== undefined && String(serviceWorkerHeader).trim().toLowerCase() !== 'script')) { sendJson(403, { error: 'This service worker is not enabled.' }); return; }
      const cookies = parseCookies(req.headers.cookie);
      const locale = localeOf(url, cookies);
      const token = privateCookie(cookies, SESSION_COOKIE, secure);
      const sameOrigin = req.headers.origin === requestOrigin && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin');
      const fetchSite = req.headers['sec-fetch-site'];
      const mayRefresh = !fetchSite || fetchSite === 'same-origin' || fetchSite === 'none';
      const isHandoff = url.pathname === '/auth/handoff' && req.method === 'POST' && addressed.userId;
      const centralHandoff = isHandoff && req.headers.origin === origin.origin && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-site');
      if (MUTATIONS.has(req.method) && !(isHandoff ? centralHandoff : sameOrigin)) { sendJson(403, { error: 'Same-origin request required.' }); return; }
      if (!['GET', 'HEAD', ...MUTATIONS].includes(req.method)) { sendJson(405, { error: 'Unsupported method.' }); return; }

      if (url.pathname === '/auth/health' && req.method === 'GET') { sendJson(200, { ok: true }); return; }
      if (trustedWorker) {
        const bytes = await readTrustedWorker(publicDirectory);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Content-Length': bytes.length,
          'Cache-Control': 'no-cache',
          'Service-Worker-Allowed': '/',
          'Content-Security-Policy': "default-src 'none'; script-src 'none'; connect-src 'none'; img-src 'self'",
        });
        res.end(req.method === 'HEAD' ? undefined : bytes); return;
      }
      if (url.pathname === '/manifest.webmanifest' && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=300' });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(manifest())); return;
      }
      if (PUBLIC_ASSETS.has(url.pathname) && (req.method === 'GET' || req.method === 'HEAD')) {
        const bytes = await readFile(path.join(publicDirectory, url.pathname.slice(1)));
        res.writeHead(200, { 'Content-Type': PUBLIC_ASSETS.get(url.pathname), 'Content-Length': bytes.length, 'Cache-Control': 'public, max-age=86400' });
        res.end(req.method === 'HEAD' ? undefined : bytes); return;
      }
      if (url.pathname === '/auth/login' && req.method === 'GET') {
        const csrfToken = opaque(), nonce = opaque();
        res.setHeader('Set-Cookie', authCookie(LOGIN_COOKIE, csrfToken, 600, secure));
        if (!addressed.userId && (!req.headers.origin || sameOrigin) && mayRefresh) {
          const portal = privateCookie(cookies, PORTAL_COOKIE, secure);
          const identity = sessions.getSession(portal, accounts);
          if (identity?.session.parentHash === null) refreshCookie(PORTAL_COOKIE, portal, renew(portal, identity));
        }
        sendHtml(200, renderLogin({ locale, next: safeInternalNext(url.searchParams.get('next')), csrfToken, nonce }), nonce); return;
      }
      if (url.pathname === '/auth/login' && req.method === 'POST') {
        const form = await readForm(req), csrf = privateCookie(cookies, LOGIN_COOKIE, secure);
        if (!equal(form.get('csrfToken'), csrf) || !/^[A-Za-z0-9_-]{43}$/.test(csrf ?? '')) { sendJson(403, { error: 'Invalid sign-in request.' }); return; }
        const username = form.get('username') ?? '', password = form.get('password') ?? '';
        const peer = req.socket.remoteAddress ?? '';
        const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer);
        const suppliedAddress = req.headers['x-real-ip'];
        // Nginx explicitly overwrites X-Real-IP. A non-loopback peer cannot
        // supply an address; syntax validation also bounds the limiter key.
        const address = loopback && typeof suppliedAddress === 'string' && isIP(suppliedAddress) ? suppliedAddress : peer;
        if (!limiter.allow(String(address), username)) { res.setHeader('Retry-After', '60'); sendJson(429, { error: message(locale, 'Too many attempts. Try again in a minute.', 'Trop de tentatives. Réessayez dans une minute.') }); return; }
        // No unbounded hashing queue: at most two memory-hard checks run in
        // this process, including unknown-account dummy verification.
        if (passwordChecks >= maxPasswordChecks) { res.setHeader('Retry-After', '2'); sendJson(429, { error: message(locale, 'Sign-in is busy. Try again shortly.', 'La connexion est occupée. Réessayez dans un instant.') }); return; }
        let user;
        passwordChecks++;
        try { user = await accounts.authenticate(username, password); }
        finally { passwordChecks--; }
        const next = safeInternalNext(form.get('next'));
        const chosenLocale = form.get('lang') === 'en' ? 'en' : form.get('lang') === 'fr' ? 'fr' : locale;
        if (!user || addressed.userId && user.id !== addressed.userId) {
          const csrfToken = opaque(), nonce = opaque();
          res.setHeader('Set-Cookie', authCookie(LOGIN_COOKIE, csrfToken, 600, secure));
          sendHtml(401, renderLogin({ locale: chosenLocale, error: message(chosenLocale, 'Username or password is incorrect.', 'Identifiant ou mot de passe incorrect.'), username, next, csrfToken, nonce }), nonce); return;
        }
        if (!addressed.userId) {
          // The central, host-only cookie groups only this browser's portal
          // logins. Other devices and direct tenant sign-ins stay independent.
          const previousPortal = privateCookie(cookies, PORTAL_COOKIE, secure);
          if (typeof previousPortal === 'string' && /^[A-Za-z0-9_-]{43}$/.test(previousPortal)) {
            sessions.revokeFamilyByHash(digest(previousPortal)); closeSession(previousPortal);
          }
          const portal = sessions.createSession(user);
          const { ticket } = handoffs.create(user, next, { parentHash: digest(portal.token) });
          const action = `${origin.protocol}//${user.id}.${origin.host}/auth/handoff`;
          res.setHeader('Set-Cookie', [sessionCookie(PORTAL_COOKIE, portal.token, portal.expiresAt), authCookie(LOGIN_COOKIE, '', 0, secure)]);
          const nonce = opaque();
          sendHtml(200, renderHandoff({ locale: chosenLocale, action, ticket, nonce, baseOrigin: origin.origin }), nonce, new URL(action).origin); return;
        }
        // Rotating a browser to another account revokes that browser's previous
        // session, including its existing SSE connections, never other devices.
        if (typeof token === 'string') { sessions.revokeSession(token); closeSession(token); }
        const session = sessions.createSession(user);
        res.setHeader('Set-Cookie', [sessionCookie(SESSION_COOKIE, session.token, session.expiresAt), authCookie(LOGIN_COOKIE, '', 0, secure), `lh-locale=${chosenLocale}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`]);
        // The account owns this origin permanently. Reauthentication clears
        // cached code and app-owned drafts, while preserving the trusted push
        // worker and its browser subscription. Explicit logout still clears
        // storage below; a different account can never use this origin.
        res.setHeader('Clear-Site-Data', '"cache"');
        const nonce = opaque(); sendHtml(200, renderLogoutPage({ locale: chosenLocale, next, nonce, signedIn: true }), nonce); return;
      }
      if (url.pathname === '/auth/handoff' && req.method === 'POST') {
        const form = await readForm(req);
        const accepted = handoffs.consume(form.get('ticket'), addressed.userId, accounts);
        if (!accepted) { sendJson(401, { error: 'This sign-in transfer has expired. Sign in again.' }); return; }
        const chosenLocale = form.get('lang') === 'en' ? 'en' : form.get('lang') === 'fr' ? 'fr' : locale;
        if (typeof token === 'string') { sessions.revokeSession(token); closeSession(token); }
        const session = sessions.createSession(accepted.user, { parentHash: accepted.parentHash });
        res.setHeader('Set-Cookie', [sessionCookie(SESSION_COOKIE, session.token, session.expiresAt), `lh-locale=${chosenLocale}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`]);
        res.setHeader('Clear-Site-Data', '"cache"');
        const nonce = opaque(); sendHtml(200, renderLogoutPage({ locale: chosenLocale, next: accepted.next, nonce, signedIn: true }), nonce); return;
      }
      // Same-site subdomains still have distinct browser authorities.
      if (req.headers.origin && req.headers.origin !== requestOrigin) { sendJson(403, { error: 'Same-origin request required.' }); return; }
      const identity = addressed.userId ? sessions.getSession(token, accounts) : null;
      const authenticated = identity?.user.id === addressed.userId ? identity : null;
      if (url.pathname === '/api/account') {
        if (req.method !== 'GET') { sendJson(405, { error: 'Unsupported method.' }); return; }
        if (!authenticated) { sendJson(401, { code: 'auth_required' }); return; }
        const expiresAt = mayRefresh ? renew(token, authenticated) : authenticated.session.expiresAt;
        if (mayRefresh) refreshCookie(SESSION_COOKIE, token, expiresAt);
        sendJson(200, { id: authenticated.user.id, username: authenticated.user.username, expiresAt }); return;
      }
      if (!authenticated) {
        if (url.pathname.startsWith('/api/') || req.headers.accept?.includes('application/json')) sendJson(401, { code: 'auth_required' });
        else redirect(`/auth/login?next=${encodeURIComponent(safeInternalNext(url.pathname + url.search))}`);
        return;
      }
      if (url.pathname === '/auth/account' && req.method === 'GET') {
        if (mayRefresh) refreshCookie(SESSION_COOKIE, token, renew(token, authenticated));
        const nonce = opaque(); sendHtml(200, renderAccount({ locale, username: authenticated.user.username, csrfToken: csrfForSession(token), nonce }), nonce); return;
      }
      if (url.pathname === '/auth/logout' && req.method === 'POST') {
        const form = await readForm(req);
        if (!equal(form.get('csrfToken'), csrfForSession(token))) { sendJson(403, { error: 'Invalid sign-out request.' }); return; }
        if (authenticated.session.parentHash) {
          sessions.revokeFamilyByHash(authenticated.session.parentHash);
          closeSessionHash(authenticated.session.parentHash);
        } else { sessions.revokeSession(token); closeSession(token); }
        res.setHeader('Set-Cookie', authCookie(SESSION_COOKIE, '', 0, secure));
        res.setHeader('Clear-Site-Data', '"cache", "storage"');
        const nonce = opaque(); sendHtml(200, renderLogoutPage({ locale, next: '/auth/login', nonce }), nonce); return;
      }
      if (url.pathname.startsWith('/auth/')) { sendJson(404, { error: 'Not found.' }); return; }

      const user = authenticated.user;
      let accountActive = 0;
      for (const stream of active) if (stream.userId === user.id) accountActive++;
      if (accountActive >= maxActivePerAccount || active.size >= maxActiveRequests) {
        res.setHeader('Retry-After', '5');
        sendJson(accountActive >= maxActivePerAccount ? 429 : 503, { error: message(locale, 'Too many active requests. Try again shortly.', 'Trop de requêtes en cours. Réessayez dans un instant.') }); return;
      }
      const target = backendTarget(user);
      const length = Number(req.headers['content-length']);
      if (Number.isFinite(length) && length > MAX_PROXY_BODY) { sendJson(413, { error: 'Request too large.' }); return; }
      const expiresAt = mayRefresh ? renew(token, authenticated) : null;
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !HOP_HEADERS.has(name) && !name.startsWith('x-forwarded-') && !name.startsWith('x-lh-account-') && name !== 'forwarded' && name !== 'authorization'));
      const connectionTokens = String(req.headers.connection ?? '').split(',').map(value => value.trim().toLowerCase());
      for (const name of connectionTokens) delete headers[name];
      // Account cookies never enter a model/plugin runtime. Keep app-owned
      // non-auth cookies such as the interface locale.
      headers.cookie = String(req.headers.cookie ?? '').split(';').filter(item => !/^\s*(?:__Host-)?lh-(?:session|login|portal)=/.test(item)).join(';');
      headers.host = addressed.host;
      headers['x-forwarded-host'] = addressed.host;
      headers['x-forwarded-proto'] = origin.protocol.slice(0, -1);
      headers['x-forwarded-for'] = String(req.headers['x-real-ip'] ?? req.socket.remoteAddress ?? '');
      headers['x-lh-account-gateway'] = '1';
      headers['x-lh-account-id'] = user.id;
      headers['x-lh-account-name'] = encodeURIComponent(user.username);
      const upstream = http.request({ ...target, method: req.method, path: url.pathname + url.search, headers }, reply => {
        if (res.destroyed) { reply.destroy(); return; }
        for (const [name, value] of Object.entries(reply.headers)) {
          if (value === undefined || HOP_HEADERS.has(name) || name.startsWith('access-control-') || ['set-cookie', 'cache-control', 'pragma', 'service-worker-allowed'].includes(name)) continue;
          res.setHeader(name, value);
        }
        // Preserve only app-owned locale cookies; a runtime must never replace
        // a gateway session, even through a forged response header.
        const allowedCookies = (reply.headers['set-cookie'] ?? []).filter(value => /^lh-locale=/.test(value) && !/;\s*domain=/i.test(value));
        if (expiresAt !== null && expiresAt - now() >= 1000) refreshCookie(SESSION_COOKIE, token, expiresAt);
        if (allowedCookies.length) res.appendHeader('Set-Cookie', allowedCookies);
        sensitiveHeaders(res);
        res.writeHead(reply.statusCode ?? 502);
        reply.pipe(res);
        reply.once('error', () => res.destroy());
      });
      const stream = { userId: user.id, sessionHash: digest(token), parentHash: authenticated.session.parentHash, token, upstream, response: res };
      active.add(stream);
      const cleanup = () => active.delete(stream);
      res.once('close', () => { cleanup(); upstream.destroy(); });
      upstream.once('error', () => { cleanup(); if (!res.headersSent) sendJson(503, { error: 'Your learning space is temporarily unavailable.' }); else res.destroy(); });
      let size = 0;
      const bounded = new Transform({ transform(chunk, encoding, callback) {
        size += chunk.length;
        if (size > MAX_PROXY_BODY) callback(new Error('Request too large.'));
        else callback(null, chunk);
      } });
      bounded.once('error', () => { upstream.destroy(); if (!res.headersSent) sendJson(413, { error: 'Request too large.' }); else res.destroy(); });
      req.once('error', () => upstream.destroy());
      req.pipe(bounded).pipe(upstream);
    } catch (error) {
      // No account file contents, credentials, request URLs or provider payloads
      // appear in diagnostics or an error response.
      if (!res.headersSent) sendJson(error?.status ?? 503, { error: error?.status ? 'The request could not be accepted.' : 'Access is temporarily unavailable.' });
      else res.destroy();
    }
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n'));
  server.on('connect', (_req, socket) => socket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n'));
  server.once('close', () => { clearInterval(timer); accountLeases.stop(); for (const stream of active) { stream.upstream.destroy(); stream.response.destroy(); } active.clear(); });
  return server;
}

async function main() {
  const bindPort = Number(process.env.LH_GATEWAY_PORT ?? 4110);
  if (!Number.isInteger(bindPort) || bindPort < 1024 || bindPort > 65535) throw new Error('Invalid gateway port.');
  const server = await createGateway({
    publicOrigin: process.env.LH_PUBLIC_ORIGIN ?? 'https://learning.mimtech.fr',
    usersFile: process.env.LH_USERS_FILE ?? '/accounts/users.json',
    sessionsFile: process.env.LH_SESSIONS_FILE ?? '/state/sessions.json',
    accountStatusDirectory: process.env.LH_ACCOUNT_STATUS_DIR,
  });
  server.listen(bindPort, '127.0.0.1', () => process.stdout.write(`LearnHarness account gateway is listening on loopback port ${bindPort}.\n`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { server.close(); server.closeAllConnections(); });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { process.stderr.write('The account gateway could not start. Check its private configuration.\n'); process.exitCode = 1; });
}
