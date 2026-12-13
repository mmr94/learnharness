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

const quiz = { prompt: "What is 2 + 2?", choices: ["3", "4", "5"], hint: "Double two" };
function preparingSession(patch: Partial<ShortReviewSession> = {}) {
	return session({ budgetMinutes: 3, remainingMs: 180_000, preparingQuizzes: true, current: null, ...patch });
}

test("preparation selects immediately, then polls without overlap or heartbeat and leaves all review time available", async t => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
	const advance = async (ms: number) => act(async () => t.mock.timers.tick(ms));
	const commands: string[] = [];
	const slow = Promise.withResolvers<ShortReviewSession>();
	await fixture(fakeApi(preparingSession(), {
		start: async input => { commands.push("start-" + input.budgetMinutes); return preparingSession(); },
		act: async (_id, command) => {
			commands.push(command.action);
			if (commands.length === 2) return preparingSession();
			if (commands.length === 3) return slow.promise;
			return quizSession();
		},
	}), async f => {
		const waiting = () => f.document.querySelector('[data-testid="review-preparing"]');
		assert.match(waiting()!.textContent!, /Preparing your review.*AI generates and checks/);
		assert.doesNotMatch(f.document.body.textContent!, /Next card|Reveal answer/);
		assert.equal(f.button("End session").disabled, false);
		assert.deepEqual(commands, ["start-3", "next"]);
		await advance(1999);
		assert.equal(commands.length, 2);
		await advance(1);
		assert.deepEqual(commands, ["start-3", "next", "next"]);
		await f.setLocale("fr");
		assert.match(waiting()!.textContent!, /Préparation de votre séance.*l’IA génère et vérifie les exercices/);
		await advance(9000);
		assert.equal(commands.length, 3);
		assert.equal(f.document.querySelector('[role="timer"]')!.textContent, "3:00");
		assert.doesNotMatch(f.document.body.textContent!, /Enregistrement de votre position/);
		await act(async () => slow.resolve(preparingSession()));
		await advance(2000);
		assert.equal(waiting(), null);
		assert.ok(f.document.querySelector('[data-testid="review-quiz"]'));
		await advance(5000);
		assert.deepEqual(commands, ["start-3", "next", "next", "next", "heartbeat"]);
	}, null, true, true);
});

test("preparing sessions can pause, resume, hide or end without polling in the background", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	for (const stop of ["hide", "finish"]) {
		const commands: string[] = [];
		await fixture(fakeApi(preparingSession(), {
			act: async (_id, command) => {
				commands.push(command.action);
				if (command.action === "finish") return session({ status: "completed", current: null });
				return preparingSession({ status: command.action === "pause" ? "paused" : "active" });
			},
		}), async f => {
			await f.click("Pause");
			await act(async () => t.mock.timers.tick(6000));
			assert.deepEqual(commands, ["pause"]);
			assert.equal(f.document.querySelector('[data-testid="review-preparing"]'), null);
			await f.click("Resume review");
			assert.deepEqual(commands, ["pause", "resume", "next"]);
			await act(async () => t.mock.timers.tick(2000));
			if (stop === "hide") await f.hide(); else await f.click("End session");
			await act(async () => t.mock.timers.tick(6000));
			assert.deepEqual(commands, ["pause", "resume", "next", "next", stop === "hide" ? "pause" : "finish"]);
		});
	}
});

test("a conflicting preparation request stops polling until a successful session refresh", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const commands: ShortReviewCommand[] = [];
	await fixture(fakeApi(preparingSession({ sheetId: "sheet-1" }), {
		act: async (_id, command) => {
			commands.push(command);
			if (commands.length === 1) throw new StudyRequestError("revision-conflict", "fixture", 409);
			return session();
		},
	}), async f => {
		assert.doesNotMatch(f.document.body.textContent!, /AI generates/);
		await act(async () => t.mock.timers.tick(2000));
		await act(async () => t.mock.timers.tick(8000));
		assert.equal(commands.length, 1);
		await f.click("Reload review");
		assert.equal(f.document.querySelector('[role="alert"]'), null);
		await act(async () => t.mock.timers.tick(2000));
		assert.deepEqual(commands.map(command => command.action), ["next", "next"]);
		assert.equal(f.button("Reveal answerSpace").disabled, false);
	});
});

test("a lost preparation poll waits for a retry and only a targeted fallback labels the original card", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const commands: ShortReviewCommand[] = [];
	await fixture(fakeApi(preparingSession(), {
		act: async (_id, command) => {
			commands.push(command);
			if (commands.length === 1) throw new Error("offline");
			return session({ current: { ...session().current!, quizUnavailable: true } });
		},
	}), async f => {
		await act(async () => t.mock.timers.tick(2000));
		assert.ok(f.document.querySelector('[role="alert"]'));
		await act(async () => t.mock.timers.tick(10000));
		assert.equal(commands.length, 1);
		await f.click("Retry the same request");
		assert.deepEqual(commands, [commands[0], commands[0]]);
		assert.equal(f.document.querySelector('[data-testid="review-preparing"]'), null);
		assert.ok(f.document.querySelector('[data-testid="review-quiz-unavailable"]'));
		assert.equal(f.button("Reveal answerSpace").disabled, false);
	});
});

function quizSession(selectedIndex?: number, patch: Partial<ShortReviewSession> = {}) {
	const card = session().current!;
	return session({ budgetMinutes: 3, current: selectedIndex === undefined
		? { ...card, question: quiz.prompt, quiz }
		: { ...card, question: "Original question", answer: "Original answer", revealed: true,
			quiz: { ...quiz, selectedIndex, correctIndex: 1, explanation: "Two pairs make four." } },
		...patch });
}

test("the mobile calculation offers a signed decimal field and restores the server's correction in French", async () => {
	const numeric = { ...quiz, choices: [], kind: "numeric" as const, level: "apply" as const, unit: "V" };
	const card = { ...session().current!, quiz: numeric };
	const saved = { ...numeric, correctValue: "-1.2", enteredValue: "-1,4", isCorrect: false, explanation: "The reference is higher." };
	await fixture(fakeApi(session({ current: card }), { act: async () => { throw new Error("No implicit reveal"); } }), async f => {
		const input = f.document.querySelector<HTMLInputElement>('[data-testid="review-number"]')!;
		assert.equal(input.getAttribute("inputMode") ?? input.getAttribute("inputmode"), "decimal");
		assert.equal(f.button("Check my answer").disabled, true);
		assert.equal(f.document.querySelector('[data-testid="review-level"]')!.textContent, "Application");
		await f.click("±");
		assert.equal(input.value, "-");
		assert.equal(f.button("Check my answer").disabled, true);
		await f.key(" ");
		assert.equal(f.document.querySelector('[data-testid="review-feedback"]'), null);
		assert.equal(f.document.querySelector('[data-testid="review-choice"]'), null);
	}, "review-ui-fixture", false, true);
	await fixture(fakeApi(session({ current: { ...card, revealed: true, quiz: saved } })), async f => {
		await f.setLocale("fr");
		assert.equal(f.document.querySelector('[data-testid="review-number"]'), null);
		assert.match(f.document.querySelector('[data-testid="review-feedback"]')!.textContent!, /-1,4 V.*-1.2 V.*The reference is higher/);
		assert.equal(f.document.querySelector('[data-testid="review-level"]')!.textContent, "Mise en pratique");
	}, "review-ui-fixture", false, true);
});

test("self-explanation shows a comparison without grading or sending any learner text", async () => {
	const exercise = { ...quiz, choices: [], kind: "explain" as const, level: "challenge" as const };
	const card = { ...session().current!, quiz: exercise };
	const commands: ShortReviewCommand[] = [];
	await fixture(fakeApi(session({ current: card }), {
		act: async (_id, command) => {
			commands.push(command);
			return session({ current: { ...card, revealed: true, quiz: { ...exercise, solution: "Four", explanation: "Two pairs." } } });
		},
	}), async f => {
		assert.equal(f.document.querySelector('[data-testid="review-number"]'), null);
		assert.equal(f.document.querySelector('[data-testid="review-choice"]'), null);
		await f.key(" ");
		await f.click("Show a hint");
		assert.equal(commands.length, 0);
		assert.doesNotMatch(f.document.body.textContent!, /Four|Two pairs/);
		await f.click("Compare with the solution");
		assert.deepEqual(commands.map(command => Object.keys(command).sort()), [["action", "expectedRevision", "requestId"]]);
		assert.equal(commands[0]?.action, "reveal");
		const feedback = f.document.querySelector('[data-testid="review-feedback"]')!;
		assert.match(feedback.textContent!, /Example answer.*Four.*Two pairs/);
		assert.doesNotMatch(feedback.textContent!, /Correct!|Not quite/);
		await f.setLocale("fr");
		assert.match(feedback.textContent!, /Exemple de réponse.*Four.*Two pairs/);
		assert.equal(f.document.querySelector('[data-testid="review-level"]')!.textContent, "Défi");
		assert.equal(commands.length, 1);
	}, "review-ui-fixture", false, true);
});

test("the three-minute mobile quiz shows an optional hint, locks the first tap, then waits for an explicit rating", async () => {
	const commands: ShortReviewCommand[] = [];
	const reveal = Promise.withResolvers<ShortReviewSession>();
	await fixture(fakeApi(session(), {
		act: async (_id, command) => {
			commands.push(command);
			switch (command.action) {
				case "next": return commands.length === 1 ? quizSession() : session({ current: { ...session().current!, presentationId: "classic" } });
				case "reveal": return reveal.promise;
				case "rate": return session({ current: null });
				default: return session({ status: "paused" });
			}
		},
	}), async f => {
		const pane = f.document.querySelector('[data-testid="review-quiz"]')!;
		const choices = [...pane.querySelectorAll<HTMLButtonElement>('[data-testid="review-choice"]')];
		assert.equal(pane.textContent?.split(quiz.prompt).length, 2);
		assert.deepEqual(choices.map(button => button.textContent), quiz.choices);
		assert.doesNotMatch(f.document.body.textContent!, /Reveal answer|Good3|Double two|Two pairs|Original answer/);
		await f.key(" ");
		await f.key("2");
		await f.click("Show a hint");
		assert.match(pane.textContent!, /Double two/);
		await f.click("Hide hint");
		assert.doesNotMatch(pane.textContent!, /Double two/);
		assert.deepEqual(commands.map(command => command.action), ["next"]);
		await act(async () => { choices[0]!.click(); choices[1]!.click(); });
		assert.ok(choices.every(button => button.disabled));
		assert.equal(choices[0]!.getAttribute("aria-pressed"), "true");
		assert.equal(pane.querySelector('[data-testid="review-feedback"]'), null);
		assert.deepEqual(commands.map(command => command.action), ["next", "reveal"]);
		assert.ok(commands[1]!.action === "reveal" && commands[1]!.choice === 0);
		await act(async () => reveal.resolve(quizSession(0, { revision: 3 })));
		assert.ok(choices.every(button => button.disabled));
		assert.match(choices[0]!.textContent!, /Your answer/);
		assert.match(choices[1]!.textContent!, /Correct answer/);
		assert.match(pane.querySelector('[data-testid="review-feedback"]')!.textContent!, /Not quite.*Two pairs make four/);
		assert.equal(pane.querySelector('[data-testid="review-hint"]'), null);
		assert.match(pane.querySelector("details:not([open])")!.textContent!, /Original question.*Original answer/);
		assert.equal(f.document.querySelectorAll("fieldset").length, 1);
		assert.equal(f.document.querySelectorAll('[data-testid="review-controls"] fieldset button').length, 4);
		assert.equal(commands.length, 2);
		await f.click("Hard2");
		assert.deepEqual(commands.map(command => command.action), ["next", "reveal", "rate", "next"]);
		assert.ok(commands[2]!.action === "rate" && commands[2]!.rating === 2);
		assert.equal(f.document.querySelector('[data-testid="review-quiz"]'), null);
		assert.equal(f.document.querySelector('[data-testid="review-quiz-unavailable"]'), null);
		assert.equal(f.document.querySelector('[data-testid="review-preparing"]'), null);
		assert.ok(f.button("Reveal answerSpace"));
	}, null, true, true);
});

test("an uncertain quiz reveal keeps the selection locked, restores correction after retry and survives pause and locale change", async () => {
	const commands: ShortReviewCommand[] = [];
	await fixture(fakeApi(quizSession(), {
		act: async (_id, command) => {
			commands.push(command);
			if (commands.length === 1) throw new Error("offline");
			return quizSession(1, { revision: commands.length, status: command.action === "pause" ? "paused" : "active" });
		},
	}), async f => {
		const buttons = () => [...f.document.querySelectorAll<HTMLButtonElement>('[data-testid="review-choice"]')];
		await act(async () => buttons()[1]!.click());
		assert.ok(buttons().every(button => button.disabled));
		assert.equal(buttons()[1]!.getAttribute("aria-pressed"), "true");
		assert.equal(f.document.querySelector('[data-testid="review-feedback"]'), null);
		await f.click("Retry the same request");
		assert.deepEqual(commands[0], commands[1]);
		assert.match(f.document.querySelector('[data-testid="review-feedback"]')!.textContent!, /Correct!/);
		await f.click("Pause");
		assert.equal(buttons().length, 0);
		await f.click("Resume review");
		await f.setLocale("fr");
		assert.equal(buttons()[1]!.getAttribute("aria-pressed"), "true");
		assert.match(buttons()[1]!.textContent!, /Votre réponse.*Réponse correcte/);
		assert.ok(buttons().every(button => button.disabled));
		assert.match(f.document.querySelector('[data-testid="review-feedback"]')!.textContent!, /Bonne réponse.*Two pairs make four/);
		assert.equal(f.document.querySelectorAll("fieldset button").length, 4);
		assert.equal(f.button("Bien3").disabled, false);
		assert.deepEqual(commands.map(command => command.action), ["reveal", "reveal", "pause", "resume"]);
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
