import assert from 'node:assert/strict';
import http, { type Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { createGateway, createLoginLimiter, backendTarget } from '../gateway/server.mjs';
import { createAccountStore } from '../gateway/accounts.mjs';

const ORIGIN = 'https://learning.example.test';
const HOST = 'learning.example.test';
type AccountId = 'a' | 'b';
const accountHost = (id: AccountId | null) => id ? `${id}.${HOST}` : HOST;
const accountOrigin = (id: AccountId | null) => `https://${accountHost(id)}`;
const PASSWORD_A = 'fixture-only-password-A';
const PASSWORD_B = 'fixture-only-password-B';
const cookiesFrom = (response: Response) => response.headers.getSetCookie().map(value => value.split(';')[0]).filter(Boolean).join('; ');
const field = (html: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1] ?? '';
const tokenFrom = (cookie: string) => /(?:^|;\s*)__Host-lh-session=([^;]+)/.exec(cookie)?.[1] ?? '';
const sessionCookie = (response: Response) => response.headers.getSetCookie().find(value => value.startsWith('__Host-lh-session='))?.split(';')[0] ?? '';
const portalCookie = (response: Response) => response.headers.getSetCookie().find(value => value.startsWith('__Host-lh-portal='))?.split(';')[0] ?? '';
const listen = (server: Server, port = 0) => new Promise<number>((resolve, reject) => {
  server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve((server.address() as {port:number}).port); });
});
const close = async (server: Server) => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); };
async function assertStreamClosed(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => { while (!(await reader.read().catch(() => ({ done: true }))).done) { /* drain already delivered chunks */ } })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Revoked session kept its event stream open.')), 2000); }),
    ]);
  } finally { clearTimeout(timer); }
}

async function fixture(run: (scope: any) => Promise<void>, options: Record<string, unknown> = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-multiuser-gateway-'));
  const usersFile = path.join(directory, 'users.json'), sessionsFile = path.join(directory, 'sessions.json');
  const accounts = createAccountStore(usersFile, { allowMissing: true });
  const captured: Record<string, any[]> = { a: [], b: [] };
  const backends: Server[] = [];
  let gateway: Server | undefined;
  try {
    const ports: number[] = [];
    for (const owner of ['a', 'b']) {
      const backend = http.createServer((req, res) => {
        captured[owner]!.push({ path: req.url, method: req.method, headers: req.headers });
        if (req.url === '/api/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${owner}\n\n`);
          const timer = setInterval(() => res.write(`data: ${owner}\n\n`), 30);
          res.once('close', () => clearInterval(timer)); return;
        }
        res.setHeader('Set-Cookie', ['__Host-lh-session=forged; Path=/; Secure', 'lh-locale=en; Path=/']);
        res.setHeader('Service-Worker-Allowed', '/');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ owner, path: req.url }));
      });
      let bound = false;
      for (let port = 4200; port <= 4299; port++) {
        if (ports.includes(port)) continue;
        try { await listen(backend, port); ports.push(port); bound = true; break; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error; }
      }
      assert(bound, 'An isolated test runtime port is available');
      backends.push(backend);
      await accounts.add({ id: owner, username: owner === 'a' ? 'alice' : 'bob', password: owner === 'a' ? PASSWORD_A : PASSWORD_B, upstreamPort: ports.at(-1)! });
    }
    gateway = await createGateway({ publicOrigin: ORIGIN, usersFile, sessionsFile, sessionRecheckMs: 20, ...options });
    const port = await listen(gateway);
    // fetch on Node 26 normalizes Host. Native HTTP preserves the authority
    // selected explicitly by each test, including deliberate cookie/host mismatches.
    const requestHost = (host: string, route: string, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      const outgoing = http.request({ hostname: '127.0.0.1', port, path: route, method: init.method ?? 'GET', headers: { ...headers, Host: host } }, incoming => {
        const responseHeaders = new Headers();
        for (let index = 0; index < incoming.rawHeaders.length; index += 2) responseHeaders.append(incoming.rawHeaders[index]!, incoming.rawHeaders[index + 1]!);
        const status = incoming.statusCode ?? 500;
        const body = init.method === 'HEAD' || [204, 205, 304].includes(status) ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
        resolve(new Response(body, { status, headers: responseHeaders }));
      });
      outgoing.once('error', reject);
      outgoing.end(init.body == null ? undefined : String(init.body));
    });
    const requestAs = (id: AccountId | null, route: string, init: RequestInit = {}) => requestHost(accountHost(id), route, init);
    const loginAs = async (id: AccountId | null, username: string, password: string, previous = '', next = '/') => {
      const page = await requestAs(id, '/auth/login');
      const csrf = field(await page.text(), 'csrfToken');
      const response = await requestAs(id, '/auth/login', { method: 'POST', headers: { Origin: accountOrigin(id), 'Content-Type': 'application/x-www-form-urlencoded', Cookie: [cookiesFrom(page), previous].filter(Boolean).join('; ') }, body: new URLSearchParams({ username, password, csrfToken: csrf, next, lang: 'fr' }) });
      return { response, cookie: sessionCookie(response), portalCookie: portalCookie(response) };
    };
    const login = (id: AccountId, previous = '') => loginAs(id, id === 'a' ? 'alice' : 'bob', id === 'a' ? PASSWORD_A : PASSWORD_B, previous);
    const portalLogin = async (id: AccountId, previousPortal = '') => {
      const central = await loginAs(null, id === 'a' ? 'alice' : 'bob', id === 'a' ? PASSWORD_A : PASSWORD_B, previousPortal);
      assert.equal(central.response.status, 200);
      assert(central.portalCookie, 'central sign-in creates a private portal session');
      const ticket = field(await central.response.text(), 'ticket');
      const response = await requestAs(id, '/auth/handoff', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ticket }) });
      assert.equal(response.status, 200);
      const cookie = sessionCookie(response); assert(cookie);
      return { response, cookie, portalCookie: central.portalCookie };
    };
    await run({ directory, accounts, captured, ports, gateway, requestAs, requestHost, login, loginAs, portalLogin, usersFile, sessionsFile });
  } finally {
    if (gateway) await close(gateway);
    for (const backend of backends) await close(backend);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('gateway keeps every API family, stream and provider operation in the authenticated runtime', async () => fixture(async ({ requestAs, login, captured }: any) => {
  const a = await login('a'), b = await login('b');
  assert.equal(a.response.status, 200); assert.equal(b.response.status, 200);
  assert(a.cookie); assert(b.cookie); assert.notEqual(a.cookie, b.cookie);
  for (const route of ['/api/chats/same-id', '/api/graph', '/api/settings', '/api/chats/same-id/images/same-image', '/api/plugins', '/api/jobs', '/api/keys', '/api/subscriptions', '/']) {
    for (const [owner, cookie] of [['a', a.cookie], ['b', b.cookie]]) {
      const response = await requestAs(owner, route, { headers: { Cookie: `${cookie}; __Host-lh-portal=fixture-portal-must-not-forward`, 'x-lh-account-id': owner === 'a' ? 'b' : 'a', 'x-lh-account-name': 'forged', 'x-lh-account-gateway': '0', 'x-forwarded-host': 'attacker.invalid', Authorization: 'Bearer fixture-never-forward' } });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).owner, owner);
      assert.equal(response.headers.get('cache-control'), 'no-store, private');
      assert.equal(response.headers.get('service-worker-allowed'), null);
      assert.equal(sessionCookie(response), cookie);
      assert(response.headers.getSetCookie().includes('lh-locale=en; Path=/'));
      assert(!response.headers.getSetCookie().some((value: string) => value.includes('forged')));
    }
  }
  for (const [owner, name] of [['a', 'alice'], ['b', 'bob']] as const) for (const call of captured[owner]) {
    assert.equal(call.headers['x-lh-account-id'], owner);
    assert.equal(call.headers['x-lh-account-name'], name);
    assert.equal(call.headers['x-lh-account-gateway'], '1');
    assert.equal(call.headers['x-forwarded-host'], accountHost(owner as AccountId));
    assert.equal(call.headers['x-forwarded-proto'], 'https');
    assert.equal(call.headers.authorization, undefined);
    assert(!String(call.headers.cookie).includes('lh-session'));
    assert(!String(call.headers.cookie).includes('lh-portal'));
  }
  const account = await requestAs('a', '/api/account', { headers: { Cookie: a.cookie } });
  assert.deepEqual(Object.keys(await account.json()).sort(), ['expiresAt', 'id', 'username']);
}));

test('authorized use refreshes only the cookie for its own origin and retains upstream locale', async () => {
  const day = 24 * 60 * 60 * 1000, year = 365 * day;
  let time = Date.now();
  await fixture(async ({ requestAs, portalLogin, sessionsFile }: any) => {
    const signedIn = await portalLogin('a');
    assert(signedIn.response.headers.getSetCookie().some((value: string) => value.includes('Max-Age=31536000')));
    const originalDeadline = time + year;
    time += 2 * day;
    const committed = fs.readFileSync(sessionsFile, 'utf8');
    for (const response of [
      await requestAs('a', '/api/account', { headers: { Cookie: signedIn.cookie, Origin: accountOrigin('b') } }),
      await requestAs('b', '/api/account', { headers: { Cookie: signedIn.cookie } }),
      await requestAs('a', '/auth/logout', { method: 'POST', headers: { Cookie: signedIn.cookie, Origin: accountOrigin('a'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'csrfToken=wrong' }),
    ]) {
      assert([401, 403].includes(response.status));
      assert.equal(response.headers.getSetCookie().length, 0);
    }
    const crossSite = await requestAs('a', '/api/account', { headers: { Cookie: signedIn.cookie, 'Sec-Fetch-Site': 'same-site' } });
    assert.equal(crossSite.status, 200);
    assert.equal(sessionCookie(crossSite), '');
    assert.equal((await crossSite.json()).expiresAt, originalDeadline);
    assert.equal(fs.readFileSync(sessionsFile, 'utf8'), committed);

    const response = await requestAs('a', '/api/settings', { headers: { Cookie: signedIn.cookie } });
    assert.equal(response.status, 200);
    assert.equal(sessionCookie(response), signedIn.cookie);
    assert.equal(portalCookie(response), '');
    assert.deepEqual(response.headers.getSetCookie(), [
      `${signedIn.cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000; Secure`,
      'lh-locale=en; Path=/',
    ]);

    time = originalDeadline - day;
    const portalPage = await requestAs(null, '/auth/login', { headers: { Cookie: signedIn.portalCookie } });
    assert.equal(portalCookie(portalPage), signedIn.portalCookie);
    assert.equal(sessionCookie(portalPage), '');
    assert(portalPage.headers.getSetCookie().some((value: string) => value.startsWith('__Host-lh-login=')));

    time = originalDeadline;
    const account = await requestAs('a', '/api/account', { headers: { Cookie: signedIn.cookie } });
    assert.equal(account.status, 200);
    assert.equal((await account.json()).expiresAt, time + year);
  }, { now: () => time });
});

test('SSE authorization rechecks cannot keep an inactive session alive', async () => {
  const day = 24 * 60 * 60 * 1000, year = 365 * day;
  let time = Date.now();
  await fixture(async ({ requestAs, login, sessionsFile }: any) => {
    const signedIn = await login('a');
    const response = await requestAs('a', '/api/events', { headers: { Cookie: signedIn.cookie } });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    try {
      assert.equal((await reader.read()).done, false);
      const committed = fs.readFileSync(sessionsFile, 'utf8');
      time += year - 1;
      await new Promise(resolve => setTimeout(resolve, 65));
      assert.equal(fs.readFileSync(sessionsFile, 'utf8'), committed);
      time++;
      await assertStreamClosed(reader);
      const expired = await requestAs('a', '/api/account', { headers: { Cookie: signedIn.cookie } });
      assert.equal(expired.status, 401);
      assert.equal(sessionCookie(expired), '');
    } finally {
      await reader.cancel().catch(() => {});
    }
  }, { now: () => time });
});

test('gateway protects every private path and refuses host/origin and CSRF bypasses', async () => fixture(async ({ requestAs, requestHost, login, captured }: any) => {
  const a = await login('a');
  assert.equal((await requestAs('a', '/api/settings')).status, 401);
  assert.equal((await requestAs('a', '/')).status, 303);
  assert.equal((await requestHost('attacker.invalid', '/api/settings', { headers: { Cookie: a.cookie } })).status, 403);
  assert.equal((await requestAs('a', '/api/settings', { method: 'PUT', headers: { Origin: 'https://attacker.invalid', Cookie: a.cookie }, body: '{}' })).status, 403);
  assert.equal((await requestAs('a', '/api/settings', { method: 'PUT', headers: { Cookie: a.cookie }, body: '{}' })).status, 403);
  assert.equal((await requestAs('a', '/api/settings', { headers: { Cookie: `${a.cookie}; ${a.cookie}` } })).status, 401);
  assert.equal((await requestAs('a', '/auth/logout', { method: 'POST', headers: { Origin: accountOrigin('a'), Cookie: a.cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken: 'incorrect' }) })).status, 403);
  assert.equal(captured.a.length, 0);
  assert.equal((await requestAs('a', '/manifest.webmanifest')).status, 200);
  assert.equal((await requestAs('a', '/icons/icon-192.png')).status, 200);
  assert.equal((await requestAs('a', '/icons/unknown.png')).status, 303);
  assert.equal((await requestAs('a', '/api/settings', { headers: { Cookie: a.cookie, 'Service-Worker': 'script' } })).status, 403);
}));

test('sign-out revokes only its session and closes only its persistent stream', async () => fixture(async ({ requestAs, login }: any) => {
  const a = await login('a'), b = await login('b');
  const streamA = await requestAs('a', '/api/events', { headers: { Cookie: a.cookie } });
  const streamB = await requestAs('b', '/api/events', { headers: { Cookie: b.cookie } });
  const readerA = streamA.body!.getReader(), readerB = streamB.body!.getReader();
  assert.match(new TextDecoder().decode((await readerA.read()).value), /data: a/);
  assert.match(new TextDecoder().decode((await readerB.read()).value), /data: b/);
  const page = await requestAs('a', '/auth/account', { headers: { Cookie: a.cookie } });
  const csrf = field(await page.text(), 'csrfToken');
  const logout = await requestAs('a', '/auth/logout', { method: 'POST', headers: { Cookie: a.cookie, Origin: accountOrigin('a'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken: csrf }) });
  assert.equal(logout.status, 200);
  assert.equal((await requestAs('a', '/api/account', { headers: { Cookie: a.cookie } })).status, 401);
  assert.equal((await requestAs('b', '/api/account', { headers: { Cookie: b.cookie } })).status, 200);
  await assertStreamClosed(readerA);
  assert.match(new TextDecoder().decode((await readerB.read()).value), /data: b/);
  await readerB.cancel();
}));

test('the active-request limit isolates saturated accounts and releases cancelled streams', async () => fixture(async ({ requestAs, login, captured }: any) => {
  const a = await login('a'), b = await login('b');
  const streamA = await requestAs('a', '/api/events', { headers: { Cookie: a.cookie } });
  assert.equal(streamA.status, 200);
  const saturated = await requestAs('a', '/api/settings', { headers: { Cookie: a.cookie } });
  assert.equal(saturated.status, 429);
  assert.equal(saturated.headers.get('retry-after'), '5');
  assert.equal(captured.a.length, 1, 'rejected requests never enter the runtime');
  const streamB = await requestAs('b', '/api/events', { headers: { Cookie: b.cookie } });
  assert.equal(streamB.status, 200, 'one saturated account leaves capacity for another');
  await streamA.body!.cancel();
  let resumed = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await requestAs('a', '/api/settings', { headers: { Cookie: a.cookie } });
    await response.text();
    if (response.status === 200) { resumed = true; break; }
    assert.equal(response.status, 429);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert(resumed, 'cancelling the event stream releases that account’s active slot');
  assert.equal(captured.a.length, 2);
  await streamB.body!.cancel();
}, { maxActivePerAccount: 1, maxActiveRequests: 2 }));

test('the global active-request limit rejects before proxying and recovers after client cancellation', async () => fixture(async ({ requestAs, login, captured }: any) => {
  const a = await login('a'), b = await login('b');
  const streamA = await requestAs('a', '/api/events', { headers: { Cookie: a.cookie } });
  assert.equal(streamA.status, 200);
  const saturated = await requestAs('b', '/api/settings', { headers: { Cookie: b.cookie } });
  assert.equal(saturated.status, 503);
  assert.equal(saturated.headers.get('retry-after'), '5');
  assert.equal(captured.b.length, 0, 'global admission rejects before opening an upstream request');
  await streamA.body!.cancel();
  let resumed = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await requestAs('b', '/api/settings', { headers: { Cookie: b.cookie } });
    await response.text();
    if (response.status === 200) { resumed = true; break; }
    assert.equal(response.status, 503);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert(resumed, 'client cancellation releases global capacity');
  assert.equal(captured.b.length, 1);
}, { maxActivePerAccount: 2, maxActiveRequests: 1 }));

test('account cookies and private reads are bound to the explicit account origin', async () => fixture(async ({ requestAs, login, loginAs, captured }: any) => {
  const a = await login('a'), b = await login('b');
  assert.equal((await requestAs('b', '/api/account', { headers: { Cookie: a.cookie } })).status, 401);
  assert.equal((await requestAs('a', '/api/settings', { headers: { Cookie: b.cookie } })).status, 401);
  assert.equal((await requestAs(null, '/api/account', { headers: { Cookie: a.cookie } })).status, 401);
  assert.equal((await requestAs(null, '/api/settings', { headers: { Cookie: a.cookie } })).status, 401);
  assert.equal((await requestAs('b', '/api/settings', { headers: { Cookie: b.cookie, Origin: accountOrigin('a') } })).status, 403);
  assert.equal((await requestAs('a', '/api/settings', { headers: { Cookie: a.cookie, Origin: ORIGIN } })).status, 403);
  assert.equal((await loginAs('b', 'alice', PASSWORD_A)).response.status, 401);
  assert.equal(captured.a.length, 0); assert.equal(captured.b.length, 0);
}));

test('central sign-in transfers a one-use ticket by POST without a central app session', async () => fixture(async ({ requestAs, loginAs, directory }: any) => {
  const central = await loginAs(null, 'alice', PASSWORD_A, '', '/chat/fixture');
  assert.equal(central.response.status, 200);
  assert.equal(central.cookie, '');
  assert(!central.response.headers.getSetCookie().some((cookie: string) => cookie.startsWith('__Host-lh-session=')));
  const html = await central.response.text(), ticket = field(html, 'ticket');
  assert.match(ticket, /^[A-Za-z0-9_-]{43}$/);
  assert.match(html, /method="post" action="https:\/\/a\.learning\.example\.test\/auth\/handoff"/);
  assert.equal(html.split(ticket).length, 2, 'ticket occurs only in the hidden form field');
  assert.match(central.response.headers.get('content-security-policy'), /form-action 'self' https:\/\/a\.learning\.example\.test/);
  assert(!fs.readFileSync(path.join(directory, 'handoffs.json'), 'utf8').includes(ticket));
  const handoff = () => requestAs('a', '/auth/handoff', { method: 'POST', headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-site', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ticket, lang: 'en', next: 'https://outside.invalid' }) });
  const admitted = await handoff();
  assert.equal(admitted.status, 200);
  const cookie = sessionCookie(admitted); assert(cookie);
  assert(!admitted.headers.getSetCookie().some((value: string) => /;\s*domain=/i.test(value)));
  const transition = await admitted.text();
  assert.match(transition, /\/chat\/fixture/); assert(!transition.includes('outside.invalid'));
  assert.equal((await (await requestAs('a', '/api/account', { headers: { Cookie: cookie } })).json()).id, 'a');
  assert.equal((await requestAs(null, '/api/account', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await handoff()).status, 401);
}));

test('handoff rejects GET, foreign origins and wrong account targets without admission', async () => fixture(async ({ requestAs, loginAs }: any) => {
  const central = await loginAs(null, 'alice', PASSWORD_A);
  const ticket = field(await central.response.text(), 'ticket');
  const post = (id: AccountId, origin: string, site?: string) => requestAs(id, '/auth/handoff', { method: 'POST', headers: { Origin: origin, ...(site ? { 'Sec-Fetch-Site': site } : {}), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ticket }) });
  const get = await requestAs('a', `/auth/handoff?ticket=${ticket}`);
  assert.equal(get.status, 303); assert.equal(sessionCookie(get), '');
  assert.equal((await requestAs('a', '/api/account')).status, 401);
  for (const origin of ['https://attacker.invalid', accountOrigin('b'), accountOrigin('a')]) {
    const rejected = await post('a', origin); assert.equal(rejected.status, 403); assert.equal(sessionCookie(rejected), '');
  }
  assert.equal((await post('a', ORIGIN, 'cross-site')).status, 403);
  const wrongTarget = await post('b', ORIGIN);
  assert.equal(wrongTarget.status, 401); assert.equal(sessionCookie(wrongTarget), '');
  assert.equal((await requestAs('b', '/api/account')).status, 401);
  assert.equal((await post('a', ORIGIN)).status, 200, 'wrong-target and origin checks do not consume the rightful transfer');
}));

test('switching the portal account revokes its old child session and stream but preserves other devices', async () => fixture(async ({ requestAs, portalLogin, login }: any) => {
  const a = await portalLogin('a'), otherDevice = await portalLogin('a'), direct = await login('a');
  const stream = await requestAs('a', '/api/events', { headers: { Cookie: a.cookie } });
  const otherStream = await requestAs('a', '/api/events', { headers: { Cookie: otherDevice.cookie } });
  const directStream = await requestAs('a', '/api/events', { headers: { Cookie: direct.cookie } });
  const reader = stream.body!.getReader(), otherReader = otherStream.body!.getReader(), directReader = directStream.body!.getReader();
  for (const current of [reader, otherReader, directReader]) assert.match(new TextDecoder().decode((await current.read()).value), /data: a/);
  const b = await portalLogin('b', a.portalCookie);
  assert.equal((await requestAs('a', '/api/account', { headers: { Cookie: a.cookie } })).status, 401);
  assert.equal((await (await requestAs('b', '/api/account', { headers: { Cookie: b.cookie } })).json()).id, 'b');
  for (const cookie of [otherDevice.cookie, direct.cookie]) assert.equal((await requestAs('a', '/api/account', { headers: { Cookie: cookie } })).status, 200);
  await assertStreamClosed(reader);
  for (const current of [otherReader, directReader]) {
    assert.match(new TextDecoder().decode((await current.read()).value), /data: a/);
    await current.cancel();
  }
}));

test('signing out a portal child revokes that family while preserving unrelated and direct sessions', async () => fixture(async ({ requestAs, portalLogin, login, sessionsFile }: any) => {
  const a = await portalLogin('a'), otherDevice = await portalLogin('a'), direct = await login('a');
  const page = await requestAs('a', '/auth/account', { headers: { Cookie: a.cookie } });
  const csrfToken = field(await page.text(), 'csrfToken');
  const response = await requestAs('a', '/auth/logout', { method: 'POST', headers: { Cookie: a.cookie, Origin: accountOrigin('a'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken }) });
  assert.equal(response.status, 200);
  assert.equal((await requestAs('a', '/api/account', { headers: { Cookie: a.cookie } })).status, 401);
  for (const cookie of [otherDevice.cookie, direct.cookie]) assert.equal((await requestAs('a', '/api/account', { headers: { Cookie: cookie } })).status, 200);
  const revokedPortalHash = createHash('sha256').update(a.portalCookie.split('=')[1]).digest('hex');
  assert(!fs.readFileSync(sessionsFile, 'utf8').includes(revokedPortalHash), 'logging out the child removes its portal authority too');
}));

test('portal cookies are hardened and never authorize private central or account requests', async () => fixture(async ({ requestAs, loginAs, captured }: any) => {
  const central = await loginAs(null, 'alice', PASSWORD_A);
  const cookie = central.portalCookie; assert(cookie);
  const raw = central.response.headers.getSetCookie().find((value: string) => value.startsWith('__Host-lh-portal='));
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert(raw.includes(attribute));
  assert.doesNotMatch(raw, /;\s*domain=/i);
  assert.equal(sessionCookie(central.response), '');
  for (const id of [null, 'a', 'b']) for (const route of ['/api/account', '/api/settings']) {
    assert.equal((await requestAs(id, route, { headers: { Cookie: cookie } })).status, 401);
  }
  assert.equal(captured.a.length, 0); assert.equal(captured.b.length, 0);
}));

test('switching the portal invalidates an unconsumed transfer from its previous family', async () => fixture(async ({ requestAs, loginAs, portalLogin }: any) => {
  const pendingA = await loginAs(null, 'alice', PASSWORD_A);
  const ticket = field(await pendingA.response.text(), 'ticket');
  assert(pendingA.portalCookie); assert(ticket);
  const b = await portalLogin('b', pendingA.portalCookie);
  const rejected = await requestAs('a', '/auth/handoff', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ticket }) });
  assert.equal(rejected.status, 401, 'revoked authority must fail closed even before the first child session exists');
  assert.equal(sessionCookie(rejected), '');
  assert.equal((await requestAs('a', '/api/account')).status, 401);
  assert.equal((await requestAs('b', '/api/account', { headers: { Cookie: b.cookie } })).status, 200);
}));

test('signing in again rotates only that browser session on the account origin', async () => fixture(async ({ requestAs, login }: any) => {
  const first = await login('a'), otherDevice = await login('a');
  const replacement = await login('a', first.cookie);
  assert.equal(replacement.response.status, 200);
  assert.equal((await requestAs('a', '/api/account', { headers: { Cookie: first.cookie } })).status, 401);
  assert.equal((await requestAs('a', '/api/account', { headers: { Cookie: otherDevice.cookie } })).status, 200);
  assert.equal((await (await requestAs('a', '/api/account', { headers: { Cookie: replacement.cookie } })).json()).id, 'a');
}));

test('manual suspension invalidates existing sessions and never routes to the old runtime', async () => fixture(async ({ requestAs, login, accounts, captured }: any) => {
  const a = await login('a');
  accounts.setEnabled('a', false);
  assert.equal((await requestAs('a', '/api/chats/same-id', { headers: { Cookie: a.cookie } })).status, 401);
  assert.equal(captured.a.length, 0);
  accounts.setEnabled('a', true);
  assert.equal((await requestAs('a', '/api/account', { headers: { Cookie: a.cookie } })).status, 401);
}));

test('login does not accept missing CSRF, exposes no password or hash, and sets hardened cookies', async () => fixture(async ({ requestAs, login, loginAs, sessionsFile }: any) => {
  const missing = await requestAs('a', '/auth/login', { method: 'POST', headers: { Origin: accountOrigin('a'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: 'alice', password: PASSWORD_A }) });
  assert.equal(missing.status, 403);
  const bad = await loginAs('a', 'alice', 'wrong-fixture-password');
  assert.equal(bad.response.status, 401); const badBody = await bad.response.text(); assert(!badBody.includes('wrong-fixture-password'));
  const a = await login('a');
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert(a.response.headers.getSetCookie().some((cookie: string) => cookie.startsWith('__Host-lh-session=') && cookie.includes(attribute)));
  const body = await a.response.text(); assert(!body.includes(PASSWORD_A)); assert(!body.includes('passwordHash'));
  const sessionData = fs.readFileSync(sessionsFile, 'utf8'); assert(!sessionData.includes(tokenFrom(a.cookie)));
}));

test('login limits accounts independently of source IP and bounds concurrent expensive password checks', async () => {
  let time = 0; const limiter = createLoginLimiter({ now: () => time, perAccount: 2, perAddress: 10, windowMs: 100, maxEntries: 10 });
  assert(limiter.allow('192.0.2.1', 'alice')); assert(limiter.allow('192.0.2.2', 'alice'));
  assert.equal(limiter.allow('192.0.2.3', 'alice'), false);
  time = 101; assert(limiter.allow('192.0.2.3', 'alice'));
  for (let index = 0; index < 50; index++) limiter.allow(`192.0.2.${index}`, `name${index}`);
  assert(limiter.size <= 10);
  let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
  await fixture(async ({ requestAs }: any) => {
    const signIn = async () => {
      const page = await requestAs('a', '/auth/login'); const csrfToken = field(await page.text(), 'csrfToken');
      return requestAs('a', '/auth/login', { method: 'POST', headers: { Cookie: cookiesFrom(page), Origin: accountOrigin('a'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: 'fixture', password: 'fixture-password', csrfToken }) });
    };
    const first = signIn(); await new Promise(resolve => setTimeout(resolve, 20));
    const second = await signIn(); assert.equal(second.status, 429); release(); assert.equal((await first).status, 401);
  }, { maxPasswordChecks: 1, accounts: { read() { return {version:1,users:[]}; }, getById() { return null; }, async authenticate() { await hold; return null; } } });
});

test('runtime destinations reject arbitrary hosts and ports', () => {
  assert.deepEqual(backendTarget({ upstreamPort: 4200 }), { hostname: '127.0.0.1', port: 4200 });
  for (const upstreamPort of [80, 443, 4110, 31292, '4200', NaN]) assert.throws(() => backendTarget({ upstreamPort }));
});
