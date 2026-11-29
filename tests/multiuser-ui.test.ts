import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { renderAccount, renderHandoff, renderLogin, renderLogoutPage, safeInternalNext } from "../gateway/ui.mjs";

function mountLogin(options: Parameters<typeof renderLogin>[0] = {}) {
	const html = renderLogin({ csrfToken: "synthetic-csrf", nonce: "synthetic-nonce", ...options });
	const dom = parseHTML(html);
	const script = dom.document.querySelector("script")!.textContent!;
	const events = new Map<string, (event: { persisted: boolean }) => void>();
	runInNewContext(script, { document: dom.document, window: { addEventListener(name: string, callback: (event: { persisted: boolean }) => void) { events.set(name, callback); } } });
	return { document: dom.document, window: dom.window, html, events };
}

test("gateway account screens expose the fork source in both languages", () => {
	for (const [locale, label] of [["fr", "Code source du fork"], ["en", "Fork source code"]] as const) {
		for (const html of [renderLogin({ locale }), renderAccount({ locale })]) {
			const link = parseHTML(html).document.querySelector("footer.source-link a")!;
			assert.equal(link.textContent, label);
			assert.equal(link.getAttribute("href"), "https://github.com/mmr94/learnharness/tree/dev/personal-learning-setup");
		}
	}
});

test("gateway login is a real localized credentials form without registration or password values", () => {
	for (const [locale, label] of [["fr", "Identifiant"], ["en", "Username"]] as const) {
		const html = renderLogin({ locale, csrfToken: "synthetic-token", nonce: "synthetic-nonce", username: "learner" });
		const { document } = parseHTML(html);
		assert.equal(document.documentElement.lang, locale);
		assert.equal(document.querySelector("form")!.getAttribute("action"), "/auth/login");
		assert.equal(document.querySelector("form")!.getAttribute("method"), "post");
		assert.ok(document.querySelector("form[novalidate]"));
		assert.equal(document.querySelector('label[for="username"]')!.textContent, label);
		assert.equal(document.querySelector('input[name="username"]')!.getAttribute("autocomplete"), "username");
		assert.equal(document.querySelector('input[name="password"]')!.getAttribute("autocomplete"), "current-password");
		assert.equal(document.querySelector('input[name="password"]')!.getAttribute("type"), "password");
		assert.equal(document.querySelector('input[name="password"]')!.getAttribute("value"), null);
		assert.equal(document.querySelector('input[name="csrfToken"]')!.getAttribute("value"), "synthetic-token");
		assert.equal(document.querySelector("style")!.getAttribute("nonce"), "synthetic-nonce");
		assert.equal(document.querySelector("script")!.getAttribute("nonce"), "synthetic-nonce");
		assert.doesNotMatch(html, /\/auth\/(?:register|signup)|window\.alert|window\.confirm|reportValidity\(/);
	}
});

test("gateway pages escape all supplied account, error, CSRF and nonce data", () => {
	const payload = '\"><img src=x onerror=alert(1)><script>bad()</script>';
	for (const html of [renderLogin({ username: payload, error: payload, csrfToken: payload, nonce: payload }), renderAccount({ username: payload, csrfToken: payload, nonce: payload })]) {
		const { document } = parseHTML(html);
		assert.equal(document.querySelectorAll("img").length, 1, "only the app mark is an image");
		assert.equal(document.querySelectorAll("script").length, 1, "untrusted data cannot add script elements");
		assert.equal(document.querySelector('[name="csrfToken"]')!.getAttribute("value"), payload);
		assert.equal(document.querySelector("style")!.getAttribute("nonce"), payload);
		assert.doesNotMatch(html, /<script>bad\(\)<\/script>/);
	}
	const { document } = parseHTML(renderLogin({ username: payload, error: payload }));
	assert.equal(document.querySelector('[name="username"]')!.getAttribute("value"), payload);
	assert.equal(document.querySelector("#login-error")!.textContent, payload);
	assert.equal(document.querySelector('[name="username"]')!.getAttribute("aria-invalid"), "true");
});

test("login preserves an internal destination and rejects external, protocol-relative and backslash redirects", () => {
	for (const value of ["https://outside.invalid/", "//outside.invalid/", "/\\outside.invalid/", "/\n/evil", "x", "a".repeat(3000)]) {
		assert.equal(safeInternalNext(value), "/");
		const { document } = parseHTML(renderLogin({ next: value }));
		assert.equal(document.querySelector('[name="next"]')!.getAttribute("value"), "/");
	}
	const value = "/chat/chat_synthetic?view=lesson#question";
	assert.equal(safeInternalNext(value), value);
	const { document } = parseHTML(renderLogin({ next: value }));
	assert.equal(document.querySelector('[name="next"]')!.getAttribute("value"), value);
	for (const link of document.querySelectorAll(".languages a")) {
		assert.equal(new URL(link.getAttribute("href")!, "https://learning.example").searchParams.get("next"), value);
	}
});

test("login password visibility and required-field validation are localized and preserve typed input", () => {
	const { document } = mountLogin({ locale: "fr", username: "learner" });
	const input = document.querySelector<HTMLInputElement>("#password")!;
	const toggle = document.querySelector<HTMLButtonElement>("#password-toggle")!;
	assert.equal(toggle.hidden, false);
	input.value = "synthetic-only-password";
	toggle.click();
	assert.equal(input.type, "text");
	assert.equal(toggle.getAttribute("aria-label"), "Masquer le mot de passe");
	assert.equal(toggle.getAttribute("aria-pressed"), "true");
	toggle.click();
	assert.equal(input.type, "password");
	assert.equal(input.value, "synthetic-only-password");
	input.value = "";
	const event = new document.defaultView!.Event("submit", { bubbles: true, cancelable: true });
	document.querySelector("form")!.dispatchEvent(event);
	assert.equal(event.defaultPrevented, true);
	assert.equal(document.querySelector("#login-error")!.textContent, "Saisissez votre identifiant et votre mot de passe.");
	assert.equal(document.querySelector<HTMLInputElement>("#username")!.value, "learner");
	assert.equal(input.getAttribute("aria-invalid"), "true");
	assert.equal(document.querySelector<HTMLButtonElement>("#sign-in")!.disabled, false);
});

test("login blocks duplicate submissions and restores its safe state when returning from browser cache", () => {
	const { document, events } = mountLogin({ locale: "en", username: "learner" });
	const form = document.querySelector("form")!, button = document.querySelector<HTMLButtonElement>("#sign-in")!;
	const password = document.querySelector<HTMLInputElement>("#password")!;
	password.value = "synthetic-only-password";
	const first = new document.defaultView!.Event("submit", { bubbles: true, cancelable: true });
	form.dispatchEvent(first);
	assert.equal(first.defaultPrevented, false);
	assert.equal(button.disabled, true);
	assert.equal(button.getAttribute("aria-busy"), "true");
	assert.equal(button.querySelector("[data-label]")!.textContent, "Signing in…");
	const duplicate = new document.defaultView!.Event("submit", { bubbles: true, cancelable: true });
	form.dispatchEvent(duplicate);
	assert.equal(duplicate.defaultPrevented, true);
	events.get("pageshow")!({ persisted: true });
	assert.equal(button.disabled, false);
	assert.equal(button.getAttribute("aria-busy"), "false");
	assert.equal(password.value, "");
	assert.equal(password.type, "password");
});

test("account page exposes only the current username and a CSRF-protected sign-out action", () => {
	const { document } = parseHTML(renderAccount({ locale: "en", username: "Learner A", csrfToken: "synthetic-csrf" }));
	assert.equal(document.querySelector(".account-name")!.textContent, "Learner A");
	assert.equal(document.querySelector("form")!.getAttribute("action"), "/auth/logout");
	assert.equal(document.querySelector('[name="csrfToken"]')!.getAttribute("value"), "synthetic-csrf");
	assert.ok(document.querySelector('a.action[href="/"]'));
	assert.doesNotMatch(document.documentElement.outerHTML, /passwordHash|upstreamPort|providerKey|users\.json/);
});

test("logout clears only LearnHarness client storage after revocation and redirects within the origin", () => {
	const html = renderLogoutPage({ locale: "en", nonce: "synthetic", next: "/auth/login?lang=en" });
	const { document } = parseHTML(html);
	const local = new Map([["lh:sidebar-open", "1"], ["other-product", "keep"]]);
	const session = new Map([["lh.openingPrompt.chat_test", "private draft"], ["unrelated", "keep"]]);
	const wrap = (map: Map<string, string>) => ({ get length() { return map.size; }, key(index: number) { return [...map.keys()][index] ?? null; }, removeItem(key: string) { map.delete(key); } });
	let destination = "";
	runInNewContext(document.querySelector("script")!.textContent!, { window: { localStorage: wrap(local), sessionStorage: wrap(session), location: { replace(value: string) { destination = value; } } } });
	assert.deepEqual([...local], [["other-product", "keep"]]);
	assert.deepEqual([...session], [["unrelated", "keep"]]);
	assert.equal(destination, "/auth/login?lang=en");
	assert.equal(parseHTML(renderLogoutPage({ next: "//outside.invalid" })).document.querySelector("a.action")!.getAttribute("href"), "/auth/login");
});

test("successful-login transition has accurate localized copy and preserves its internal destination", () => {
	for (const [locale, heading] of [["fr", "Connexion réussie"], ["en", "Signed in"]] as const) {
		const { document } = parseHTML(renderLogoutPage({ locale, signedIn: true, next: "/chat/synthetic", nonce: "synthetic" }));
		assert.equal(document.querySelector("h1")!.textContent, heading);
		assert.equal(document.querySelector("a.action")!.getAttribute("href"), "/chat/synthetic");
		assert.doesNotMatch(document.querySelector("main")!.textContent!, /déconnecté|signed out/);
	}
	assert.equal(parseHTML(renderLogoutPage({ signedIn: true })).document.querySelector("a.action")!.getAttribute("href"), "/");
});

test("account transitions notify other tabs without sending an identity, credential, destination or draft", () => {
	const { document } = parseHTML(renderLogoutPage({ signedIn: true, next: "/chat/private-destination" }));
	const messages: unknown[] = [], channels: string[] = [], markers: [string, string][] = [], removed: string[] = [];
	let closed = 0, destination = "";
	class Channel {
		constructor(name: string) { channels.push(name); }
		postMessage(value: unknown) { messages.push(value); }
		close() { closed++; }
	}
	const storage = { length: 0, key() { return null; }, setItem(key: string, value: string) { markers.push([key, value]); }, removeItem(key: string) { removed.push(key); } };
	runInNewContext(document.querySelector("script")!.textContent!, { window: { BroadcastChannel: Channel, localStorage: storage, sessionStorage: storage, location: { replace(value: string) { destination = value; } } } });
	assert.deepEqual(channels, ["lh-account-session"]);
	assert.equal(JSON.stringify(messages), '[{"type":"session-changed"}]');
	assert.equal(closed, 1);
	assert.equal(markers.length, 1);
	assert.equal(markers[0]![0], "lh:account-session-event");
	assert.ok(markers[0]![1].length > 4);
	assert.deepEqual(removed, ["lh:account-session-event"]);
	assert.doesNotMatch(JSON.stringify({ messages, markers }), /private-destination|password|token|userId|username/);
	assert.equal(destination, "/chat/private-destination");
});

test("account handoff places its ticket only in a POST body and escapes it as data", () => {
	const ticket = 'synthetic-ticket-\"><script>not-code()</script>&';
	const html = renderHandoff({ action: "https://learner-a.learning.mimtech.fr/auth/handoff", ticket, locale: "fr", nonce: "synthetic" });
	const { document } = parseHTML(html);
	assert.equal(document.querySelector("h1")!.textContent, "Connexion réussie");
	assert.equal(document.querySelector("form")!.getAttribute("method"), "post");
	assert.equal(document.querySelector("form")!.getAttribute("action"), "https://learner-a.learning.mimtech.fr/auth/handoff");
	assert.equal(document.querySelectorAll("form input").length, 2);
	assert.equal(document.querySelector('input[name="lang"]')!.getAttribute("value"), "fr");
	assert.equal(document.querySelector('input[name="ticket"]')!.getAttribute("value"), ticket);
	assert.equal(document.querySelectorAll("script").length, 1);
	assert.doesNotMatch(document.querySelector("script")!.textContent!, /synthetic-ticket|not-code/);
	assert.doesNotMatch(document.documentElement.textContent!, /synthetic-ticket|not-code/);
	for (const element of document.querySelectorAll("[href],[src],[action]")) for (const attribute of ["href", "src", "action"]) {
		assert.doesNotMatch(element.getAttribute(attribute) ?? "", /synthetic-ticket|not-code/);
	}
	assert.equal(document.querySelector("#handoff-submit")!.textContent, "Continuer");
	assert.equal(document.querySelector("script")!.getAttribute("nonce"), "synthetic");
	assert.equal(parseHTML(renderHandoff({ action: "https://learner-a.learning.mimtech.fr/auth/handoff", locale: "en" })).document.querySelector('input[name="lang"]')!.getAttribute("value"), "en");
});

test("account handoff refuses external origins, non-HTTPS destinations and URL metadata", () => {
	for (const action of [
		"https://outside.invalid/auth/handoff", "http://learner-a.learning.mimtech.fr/auth/handoff",
		"https://learning.mimtech.fr/auth/handoff", "https://nested.learner-a.learning.mimtech.fr/auth/handoff",
		"https://learner-a.learning.mimtech.fr:444/auth/handoff", "https://user:secret@learner-a.learning.mimtech.fr/auth/handoff",
		"https://learner-a.learning.mimtech.fr/auth/handoff?ticket=synthetic", "https://learner-a.learning.mimtech.fr/auth/handoff#synthetic",
		"https://learner-a.learning.mimtech.fr/other", "/auth/handoff",
	]) assert.throws(() => renderHandoff({ action, ticket: "synthetic" }), /Invalid account handoff destination/);
	assert.match(renderHandoff({ action: "https://alice.accounts.example/auth/handoff", baseOrigin: "https://accounts.example", locale: "en" }), /<h1>Signed in<\/h1>/);
});
