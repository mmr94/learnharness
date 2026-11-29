import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import {
	AccountAccess, AccountProvider, accountLoginPath, clearAccountClientState,
	createAccountVerifier, type AccountVerificationState,
} from "../components/account-access.tsx";
import { LocaleProvider } from "../components/i18n.tsx";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}

test("session checks coalesce and the same account can retain its mounted tree", async () => {
	const pending = deferred<Response>();
	const states: AccountVerificationState[] = [];
	let calls = 0, changes = 0;
	const verifier = createAccountVerifier({ accountId: "a", fetchAccount: async () => { calls++; return pending.promise; }, onState: state => states.push(state), onChanged: () => changes++ });
	const first = verifier.verify(), second = verifier.verify();
	assert.equal(first, second);
	await Promise.resolve();
	assert.equal(calls, 1);
	pending.resolve(Response.json({ id: "a", username: "Save" }));
	await first;
	assert.deepEqual(states, ["checking", "ready"]);
	assert.equal(changes, 0);
	verifier.dispose();
});

test("revocation or a changed account is terminal and cannot be restored by stale results", async () => {
	for (const response of [Response.json({ id: "b" }), Response.json({ code: "auth_required" }, { status: 401 })]) {
		const states: AccountVerificationState[] = [];
		let changes = 0;
		const verifier = createAccountVerifier({ accountId: "a", fetchAccount: async () => response, onState: state => states.push(state), onChanged: () => changes++ });
		await verifier.verify();
		await verifier.verify();
		assert.deepEqual(states, ["checking", "changed"]);
		assert.equal(changes, 1);
		verifier.dispose();
	}
	const pending = deferred<Response>();
	const states: AccountVerificationState[] = [];
	let aborted = false;
	const verifier = createAccountVerifier({ accountId: "a", fetchAccount: async signal => { signal.addEventListener("abort", () => { aborted = true; }); return pending.promise; }, onState: state => states.push(state), onChanged: () => {} });
	const result = verifier.verify();
	await Promise.resolve();
	verifier.markChanged();
	pending.resolve(Response.json({ id: "a" }));
	await result;
	assert.equal(aborted, true);
	assert.deepEqual(states, ["checking", "changed"]);
});

test("verification fails closed for network, server, and malformed responses and can retry", async () => {
	const answers: (() => Promise<Response>)[] = [
		async () => { throw new Error("offline"); },
		async () => Response.json({ code: "unavailable" }, { status: 503 }),
		async () => Response.json({ username: "missing id" }),
		async () => Response.json({ id: "a" }),
	];
	const states: AccountVerificationState[] = [];
	const verifier = createAccountVerifier({ accountId: "a", fetchAccount: async () => answers.shift()!(), onState: state => states.push(state), onChanged: () => { assert.fail("availability failure must not impersonate a logout"); } });
	for (let index = 0; index < 4; index++) await verifier.verify();
	assert.deepEqual(states, ["checking", "unavailable", "checking", "unavailable", "checking", "unavailable", "checking", "ready"]);
	verifier.dispose();
});

test("disposed checks cannot call state or navigation observers", async () => {
	const pending = deferred<Response>();
	const states: AccountVerificationState[] = [];
	let changes = 0;
	const verifier = createAccountVerifier({ accountId: "a", fetchAccount: async () => pending.promise, onState: state => states.push(state), onChanged: () => changes++ });
	const result = verifier.verify();
	await Promise.resolve();
	verifier.dispose();
	pending.resolve(Response.json({ id: "b" }));
	await result;
	assert.deepEqual(states, ["checking"]);
	assert.equal(changes, 0);
});

test("a newer session signal invalidates the old in-flight identity check", async () => {
	const pending = [deferred<Response>(), deferred<Response>()];
	let calls = 0;
	const states: AccountVerificationState[] = [];
	const verifier = createAccountVerifier({ accountId: "a", fetchAccount: async () => pending[calls++]!.promise, onState: state => states.push(state), onChanged: () => {} });
	const old = verifier.verify();
	await Promise.resolve();
	verifier.invalidate();
	const latest = verifier.verify();
	await Promise.resolve();
	pending[0]!.resolve(Response.json({ id: "a" }));
	await old;
	assert.deepEqual(states, ["checking", "checking"], "a stale successful response cannot expose cached lessons");
	pending[1]!.resolve(Response.json({ id: "b" }));
	await latest;
	assert.deepEqual(states, ["checking", "checking", "changed"]);
	verifier.dispose();
});

test("a stalled verification reaches a retryable unavailable state and aborts its fetch", async () => {
	const states: AccountVerificationState[] = [];
	let aborted = false;
	const verifier = createAccountVerifier({ accountId: "a", timeoutMs: 10, fetchAccount: signal => { signal.addEventListener("abort", () => { aborted = true; }); return new Promise<Response>(() => {}); }, onState: state => states.push(state), onChanged: () => {} });
	await verifier.verify();
	assert.equal(aborted, true);
	assert.deepEqual(states, ["checking", "unavailable"]);
	verifier.dispose();
});

test("account changes clear only LearnHarness client state and retain internal login destinations", () => {
	const values = new Map([['lh:sidebar-open', '1'], ['lh.openingPrompt.a', 'private'], ['other-app', 'keep'], ['lh-other', 'keep']]);
	const storage = { get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null, removeItem: (key: string) => { values.delete(key); } };
	clearAccountClientState([storage]);
	assert.deepEqual([...values], [['other-app', 'keep'], ['lh-other', 'keep']]);
	assert.equal(accountLoginPath("/chat/a?draft=1"), "/auth/login?next=%2Fchat%2Fa%3Fdraft%3D1");
	for (const path of ["https://example.invalid/", "//example.invalid/", "/\\example.invalid/", "/\nunsafe"]) assert.equal(accountLoginPath(path), "/auth/login?next=%2F");
});

test("unmanaged mode renders the existing application without an account link", () => {
	assert.equal(renderToStaticMarkup(<AccountProvider><main>Local draft</main><AccountAccess /></AccountProvider>), "<main>Local draft</main>");
	const html = renderToStaticMarkup(<LocaleProvider initialLocale="fr"><AccountProvider enabled initialAccount={{ id: "a", username: "Save" }}><AccountAccess /></AccountProvider></LocaleProvider>);
	assert.match(html, /href="\/auth\/account"/);
	assert.match(html, />Save<\/span>/, "account names are not translated like UI messages");
	assert.doesNotMatch(html, />Enregistrer<\/span>/);
});

test("BFCache checking masks synchronously, preserves an answer on success and blocks a changed account", async () => {
	const dom = parseHTML("<html><body><div id='root'></div><div id='portal'>Private modal</div></body></html>");
	const replacements = { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const requests: ReturnType<typeof deferred<Response>>[] = [];
	const redirects: string[] = [];
	let clears = 0;
	const runtime = {
		fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => { assert.equal(init?.cache, "no-store"); const request = deferred<Response>(); requests.push(request); return request.promise; }) as typeof fetch,
		redirect: (path: string) => redirects.push(path), clearStorage: () => { clears++; }, currentPath: () => "/chat/a",
	};
	const root = createRoot(dom.document.getElementById("root")!);
	const account = { id: "a", username: "Save" };
	try {
		await act(async () => root.render(<AccountProvider enabled initialAccount={account} runtime={runtime}><input defaultValue="my private draft" /><AccountAccess /></AccountProvider>));
		const answer = dom.document.querySelector("input")!;
		answer.value = "edited answer";
		const restored = new dom.window.Event("pageshow");
		Object.defineProperty(restored, "persisted", { value: true });
		await act(async () => {
			dom.window.dispatchEvent(restored);
			assert.equal(dom.document.documentElement.getAttribute("data-lh-account-checking"), "true", "all app and portal content is masked before awaiting HTTP");
			await Promise.resolve();
		});
		assert.equal(requests.length, 1);
		assert.equal(dom.document.querySelector("input"), answer);
		await act(async () => { requests[0]!.resolve(Response.json({ id: "a" })); });
		assert.equal(dom.document.documentElement.hasAttribute("data-lh-account-checking"), false);
		assert.equal(dom.document.querySelector("input"), answer);
		assert.equal(answer.value, "edited answer");
		assert.equal(redirects.length, 0);
		await act(async () => { dom.window.dispatchEvent(new dom.window.Event("focus")); await Promise.resolve(); });
		await act(async () => { requests[1]!.resolve(Response.json({ id: "b" })); });
		assert.equal(clears, 1);
		assert.deepEqual(redirects, ["/auth/login?next=%2Fchat%2Fa"]);
		assert.match(dom.document.querySelector('[role="alert"]')?.textContent ?? "", /Your session has changed/);
		assert.equal(dom.document.querySelector(".lh-account-content")?.getAttribute("aria-hidden"), "true");
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
});

test("an initial account prop replacement never renders the other account's content", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const replacements = { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const redirects: string[] = [];
	const runtime = { redirect: (path: string) => redirects.push(path), clearStorage: () => {}, currentPath: () => "/" };
	const root = createRoot(dom.document.getElementById("root")!);
	try {
		await act(async () => root.render(<AccountProvider enabled initialAccount={{ id: "a", username: "Alice" }} runtime={runtime}><p>Alice draft</p></AccountProvider>));
		await act(async () => root.render(<AccountProvider enabled initialAccount={{ id: "b", username: "Bob" }} runtime={runtime}><p>Bob lesson</p></AccountProvider>));
		assert.doesNotMatch(dom.document.body.textContent ?? "", /Bob lesson/);
		assert.deepEqual(redirects, ["/auth/login?next=%2F"]);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
});

test("other-tab signals refetch canonical identity, ignore preference changes, and release channel listeners", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const channels: FakeChannel[] = [];
	class FakeChannel {
		readonly name: string;
		closed = false;
		listeners = new Set<(event: { data: unknown }) => void>();
		constructor(name: string) { this.name = name; channels.push(this); }
		addEventListener(_name: string, listener: (event: { data: unknown }) => void) { this.listeners.add(listener); }
		removeEventListener(_name: string, listener: (event: { data: unknown }) => void) { this.listeners.delete(listener); }
		close() { this.closed = true; }
		emit(data: unknown) { for (const listener of this.listeners) listener({ data }); }
	}
	Object.defineProperty(dom.window, "BroadcastChannel", { configurable: true, value: FakeChannel });
	const replacements = { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const requests: ReturnType<typeof deferred<Response>>[] = [];
	const redirects: string[] = [];
	const runtime = { fetch: (async () => { const request = deferred<Response>(); requests.push(request); return request.promise; }) as typeof fetch, redirect: (path: string) => redirects.push(path), clearStorage: () => {}, currentPath: () => "/" };
	const root = createRoot(dom.document.getElementById("root")!);
	try {
		await act(async () => root.render(<AccountProvider enabled initialAccount={{ id: "a", username: "Alice" }} runtime={runtime}><input defaultValue="private draft" /></AccountProvider>));
		assert.equal(channels[0]?.name, "lh-account-session");
		const answer = dom.document.querySelector("input")!;
		const preference = new dom.window.Event("storage"); Object.defineProperty(preference, "key", { value: "lh:sidebar-open" });
		await act(async () => { dom.window.dispatchEvent(preference); channels[0]!.emit({ type: "unrelated", id: "b" }); });
		assert.equal(requests.length, 0);
		await act(async () => { channels[0]!.emit({ type: "session-changed", id: "b", token: "ignored" }); await Promise.resolve(); });
		assert.equal(dom.document.documentElement.getAttribute("data-lh-account-checking"), "true");
		await act(async () => { requests[0]!.resolve(Response.json({ id: "a" })); });
		assert.equal(dom.document.querySelector("input"), answer);
		assert.equal(answer.value, "private draft");
		assert.deepEqual(redirects, [], "broadcast data is never treated as identity authority");
		const changed = new dom.window.Event("storage"); Object.defineProperty(changed, "key", { value: "lh:account-session-event" });
		await act(async () => { dom.window.dispatchEvent(changed); await Promise.resolve(); });
		await act(async () => { requests[1]!.resolve(Response.json({ id: "b" })); });
		assert.deepEqual(redirects, ["/auth/login?next=%2F"]);
	} finally {
		await act(async () => root.unmount());
		assert.equal(channels[0]?.closed, true);
		assert.equal(channels[0]?.listeners.size, 0);
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
});
