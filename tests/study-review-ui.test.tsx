import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { ReviewWorkspace } from "../components/review/review-workspace.tsx";
import { LocaleProvider, useLocale } from "../components/i18n.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { StudyRequestError } from "../lib/study-client.ts";
import type { ShortReviewApi } from "../components/review/api.ts";
import type { ShortReviewCommand, ShortReviewSession } from "../src/core/study-review.ts";

function session(patch: Partial<ShortReviewSession> = {}): ShortReviewSession {
	return {
		id: "review-ui-fixture", revision: 1, status: "active", budgetMinutes: 5,
		elapsedActiveMs: 0, remainingMs: 300_000, budgetReached: false,
		counts: { reviewed: 0, again: 0, hard: 0, good: 0, easy: 0 },
		createdAt: "2026-11-29T12:00:00Z", updatedAt: "2026-11-29T12:00:00Z", scope: {},
		current: { presentationId: "presentation-1", propositionId: "proposition-1", cueId: "cue-1", question: "Hard", revealed: false, needsRefresh: false },
		pendingRating: null, issue: null, leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(), nextDue: null,
		...patch,
	};
}

function fakeApi(current = session(), changes: Partial<ShortReviewApi> = {}): ShortReviewApi {
	return {
		readiness: async () => ({ duePropositions: 1, newAvailable: 0, nextDue: null }),
		list: async () => ({ items: [], total: 0, offset: 0, limit: 10 }),
		get: async () => current,
		start: async input => session({ budgetMinutes: input.budgetMinutes, current: null }),
		act: async (_id, command) => ({ ...current, revision: current.revision + 1, ...(command.action === "pause" ? { status: "paused", pauseReason: "hidden" } : {}) }),
		...changes,
	};
}

async function fixture(api: ShortReviewApi, run: (f: {
	document: Document;
	window: Window;
	button: (label: string) => HTMLButtonElement;
	click: (label: string) => Promise<void>;
	setLocale: (locale: "fr" | "en") => Promise<void>;
	key: (key: string, extra?: Record<string, unknown>) => Promise<void>;
	hide: () => Promise<void>;
}) => Promise<void>, initialSessionId: string | null = "review-ui-fixture", quickStart = false, mobile = false) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	let visibility = "visible";
	Object.defineProperty(dom.document, "visibilityState", { configurable: true, get: () => visibility });
	const location = { protocol: "http:", href: "http://localhost/review" };
	Object.assign(dom.window, { location });
	const values = new Map<string, string>();
	const localStorage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
	const globals = { React, window: dom.window, self: dom.window, document: dom.document, location, localStorage, CustomEvent: dom.window.CustomEvent, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true };
	if (mobile) Object.assign(globals, { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	let changeLocale!: (locale: "fr" | "en") => void;
	function LocaleProbe() { changeLocale = useLocale().setLocale; return null; }
	const onSessionChange = () => {};
	const connect = () => ({ close() {}, onOpen() {}, onEvent() {} });
	const plain = (text: string) => <p data-review-markdown="">{text}</p>;
	const button = (label: string) => {
		const found = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === label);
		assert.ok(found, `missing button ${label}`); return found;
	};
	try {
		const workspace = <LocaleProvider initialLocale="en"><ServerEventsProvider connect={connect}><LocaleProbe /><ReviewWorkspace api={api} initialSessionId={initialSessionId ?? undefined} quickStart={quickStart} onSessionChange={onSessionChange} renderMarkdown={plain} /></ServerEventsProvider></LocaleProvider>;
		const view = mobile ? <SidebarProvider>{workspace}</SidebarProvider> : workspace;
		await act(async () => root.render(quickStart ? <React.StrictMode>{view}</React.StrictMode> : view));
		await run({
			document: dom.document as unknown as Document, window: dom.window as unknown as Window, button,
			click: async label => { await act(async () => button(label).click()); },
			setLocale: async locale => { await act(async () => changeLocale(locale)); },
			key: async (key, extra = {}) => { const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true }); Object.assign(event, { key, ...extra }); await act(async () => { dom.document.body.dispatchEvent(event); }); },
			hide: async () => { visibility = "hidden"; await act(async () => { dom.document.dispatchEvent(new dom.window.Event("visibilitychange")); }); },
		});
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
}

test("mobile review puts resume first and keeps short duration labels accessible above folded history", async () => {
	const existing = session({ status: "paused", current: null });
	await fixture(fakeApi(existing, {
		list: async () => ({ items: [existing], total: 1, offset: 0, limit: 10 }),
	}), async ({ document, setLocale }) => {
		const resume = document.querySelector("section > a");
		assert.equal(resume?.getAttribute("href"), "/review?session=review-ui-fixture");
		assert.match(resume?.textContent ?? "", /Resume review/);
		assert.equal(resume?.nextElementSibling?.localName, "fieldset");
		const durations = [...document.querySelectorAll('input[type="radio"]')];
		assert.deepEqual(durations.map(input => input.getAttribute("aria-label")), ["3 minutes", "5 minutes", "10 minutes"]);
		assert.deepEqual(durations.map(input => input.parentElement?.textContent), ["3 min", "5 min", "10 min"]);
		const history = [...document.querySelectorAll("details")].find(node => node.querySelector("summary")?.textContent === "Review history");
		assert.ok(history && !history.hasAttribute("open"));
		await setLocale("fr");
		assert.equal(durations[0]?.parentElement?.textContent, "3 min");
	}, null, false, true);
});

test("the three-minute shortcut starts and selects exactly once across strict mode and locale changes", async () => {
	const commands: string[] = [];
	await fixture(fakeApi(session(), {
		start: async input => { commands.push(`start-${input.budgetMinutes}`); return session({ current: null, budgetMinutes: 3 }); },
		act: async (_id, command) => { commands.push(command.action); return session({ budgetMinutes: 3 }); },
	}), async f => {
		assert.ok(f.button("Reveal answerSpace"));
		await f.setLocale("fr");
		assert.deepEqual(commands, ["start-3", "next"]);
	}, null, true);
});

test("the shortcut reopens an active or paused review without changing the learner's state", async () => {
	for (const status of ["active", "paused"] as const) {
		const existing = session({ status });
		const calls: string[] = [];
		await fixture(fakeApi(existing, {
			list: async () => ({ items: [existing], total: 1, offset: 0, limit: 10 }),
			get: async id => { calls.push(id); return existing; },
			start: async () => { calls.push("start"); return existing; },
			act: async (_id, command) => { calls.push(command.action); return existing; },
		}), async f => {
			assert.deepEqual(calls, [existing.id]);
			assert.ok(f.button(status === "paused" ? "Resume review" : "Reveal answerSpace"));
		}, null, true);
	}
});

test("the shortcut never starts while history is uncertain or no cards are available", async () => {
	for (const blocked of ["history", "empty"]) {
		let starts = 0;
		await fixture(fakeApi(session(), {
			list: async () => {
				if (blocked === "history") throw new Error("offline");
				return { items: [], total: 0, offset: 0, limit: 10 };
			},
			readiness: async () => ({ duePropositions: blocked === "history" ? 1 : 0, newAvailable: 0, nextDue: null }),
			start: async () => { starts++; return session(); },
		}), async f => {
			assert.equal(starts, 0);
			assert.equal(f.document.querySelector<HTMLInputElement>('input[value="3"]')?.checked, true);
		}, null, true);
	}
});

test("quick review hides the answer until reveal and preserves the card when switching locale", async () => {
	let gets = 0, reveals = 0;
	const start = session();
	await fixture(fakeApi(start, {
		get: async () => { gets++; return start; },
		act: async (_id, command) => {
			if (command.action === "reveal") { reveals++; return session({ revision: 2, current: { ...start.current!, revealed: true, answer: "Literal answer fixture" } }); }
			return session({ status: "paused" });
		},
	}), async f => {
		assert.equal(f.document.querySelector("[aria-label='Answer']"), null);
		assert.equal(f.document.body.textContent?.includes("Literal answer fixture"), false);
		await f.click("Reveal answerSpace");
		assert.equal(reveals, 1);
		assert.equal(f.document.querySelector("[aria-label='Answer']")?.textContent?.includes("Literal answer fixture"), true);
		await f.setLocale("fr");
		assert.equal(gets, 1, "locale does not restart the saved review");
		assert.equal(f.document.title, "Révision rapide — LearnHarness");
		assert.ok([...f.document.querySelectorAll("[data-review-markdown]")].some(item => item.textContent === "Hard"), "the literal question is not translated as a UI label");
		assert.ok(f.document.body.textContent?.includes("Literal answer fixture"));
		assert.ok(f.document.body.textContent?.includes("Difficile"), "rating controls do follow the locale");
	});
});

test("expiration keeps the current card usable and never supplies a recall rating", async () => {
	const commands: ShortReviewCommand[] = [];
	await fixture(fakeApi(session({ remainingMs: 0, budgetReached: true }), { act: async (_id, command) => { commands.push(command); return session({ remainingMs: 0, budgetReached: true, current: { ...session().current!, revealed: true, answer: "Answer" } }); } }), async f => {
		assert.ok(f.document.body.textContent?.includes("Your time is up. Finish this card at your own pace"));
		assert.equal(f.button("Reveal answerSpace").disabled, false);
		assert.equal(commands.length, 0);
		await f.click("Reveal answerSpace");
		assert.deepEqual(commands.map(command => command.action), ["reveal"]);
		assert.equal(f.button("Good3").disabled, false, "the learner can still assess this current card");
	});
});

test("IME and modified shortcuts do not reveal or rate, and hidden pages request a saved pause", async () => {
	const commands: Array<{ command: ShortReviewCommand; keepalive?: boolean }> = [];
	await fixture(fakeApi(session(), { act: async (_id, command, options) => { commands.push({ command, keepalive: options?.keepalive }); return session({ status: "paused", pauseReason: "hidden" }); } }), async f => {
		await f.key(" ", { isComposing: true });
		await f.key("1", { ctrlKey: true });
		assert.equal(commands.length, 0);
		await f.hide();
		assert.equal(commands.length, 1);
		assert.equal(commands[0]!.command.action, "pause");
		assert.equal(commands[0]!.keepalive, true);
		assert.ok(f.document.body.textContent?.includes("Activity paused while you were away"));
	});
});

test("a pending native rating offers reconciliation and blocks another assessment", async () => {
	const start = session({ status: "paused", pauseReason: "uncertain-rating", pendingRating: { requestId: "persisted-rating", rating: 2, submittedAt: "2026-11-29T12:00:00Z", uncertain: true }, issue: { code: "rating-uncertain" } });
	const commands: ShortReviewCommand[] = [];
	await fixture(fakeApi(start, { act: async (_id, command) => { commands.push(command); return session({ status: "paused", revision: 2, current: null }); } }), async f => {
		assert.equal(f.document.querySelector("[aria-label='Answer']"), null);
		assert.equal(f.button("Resume review").disabled, true);
		await f.click("Check saved result");
		assert.deepEqual(commands.map(command => command.action), ["reconcile"]);
		assert.equal("rating" in commands[0]!, false);
		assert.equal(f.button("Resume review").disabled, false);
	});
});

test("an unavailable read explains loading recovery without implying a lost saved rating", async () => {
	let mutations = 0;
	await fixture(fakeApi(session(), {
		readiness: async () => { throw new StudyRequestError("service_unavailable", "fixture unavailable", 503); },
		start: async () => { mutations++; return session(); },
	}), async f => {
		assert.ok(f.document.body.textContent?.includes("Could not load the review. Retry when connected."));
		assert.equal(f.document.body.textContent?.includes("The response was lost."), false);
		const start = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.includes("Start review"));
		assert.equal(start?.disabled, true);
		assert.equal(mutations, 0);
	}, null);
});
