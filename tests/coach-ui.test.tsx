import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { CoachExerciseView } from "../components/coach/coach-screen.tsx";
import { LocaleProvider } from "../components/i18n.tsx";
import { StudyRequestError } from "../lib/study-client.ts";
import type { CoachFeedback, CoachTask } from "../src/core/coach.ts";

const task: CoachTask = {
	id: "exercise", cardId: "card", createdAt: 1, notion: "Voltage",
	kind: "quiz", prompt: "Choose an answer.", choices: ["Save", "Cancel"], hint: "A private hint",
};

test("exercise formats keep content literal and hide hints before the learner asks", () => {
	for (const kind of ["quiz", "code", "practice", "scenario", "open", "explain", "cloze", "diagram"] as const) {
		const html = renderToStaticMarkup(<LocaleProvider initialLocale="fr">
			<CoachExerciseView task={{ ...task, kind, prompt: "<script>Save</script>", diagram: kind === "diagram" ? "A -> ___" : undefined }}
				position={2} total={3} reload={() => {}} onNext={() => {}} />
		</LocaleProvider>);
		assert.match(html, /Exercice 2 sur 3/);
		assert.match(html, /&lt;script&gt;Save&lt;\/script&gt;/);
		assert.doesNotMatch(html, /A private hint|<script>|coach-feedback/);
		assert.match(html, kind === "quiz" ? /type="radio"/ : /<textarea/);
		if (kind === "diagram") assert.match(html, /A -&gt; ___/);
	}
});

test("hint survives a remount and ambiguous submission retries exactly the same attempt", async () => {
	const { window, document } = parseHTML("<html><body><div id='root'></div></body></html>");
	const tab = new Map<string, string>();
	const sessionStorage = { getItem: (key: string) => tab.get(key), setItem: (key: string, value: string) => tab.set(key, value), removeItem: (key: string) => tab.delete(key) };
	const globals = { React, sessionStorage, window, document, self: window, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("#root")!);
	const calls: unknown[] = [];
	const result: CoachFeedback = {
		attempt: { exerciseId: task.id, cardId: task.cardId, at: 1, result: "ungraded", assisted: true },
		solution: "Expected answer", explanation: "Explanation", feedback: "",
	};
	const render = (key: string) => act(async () => root.render(<CoachExerciseView key={key} task={task} onNext={() => {}} reload={() => {}} position={1} total={1} submit={async input => {
		calls.push(input);
		if (calls.length === 1) throw new StudyRequestError("network_error", "Offline", 0, undefined, true);
		return result;
	}} />));
	const send = () => document.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
	try {
		await render("first");
		await act(async () => document.querySelector<HTMLButtonElement>("[data-testid=coach-hint]")!.click());
		await render("reloaded");
		assert.match(document.body.textContent!, /A private hint/);
		const choice = document.querySelector<HTMLInputElement>("input")!;
		await act(async () => { choice.checked = true; choice.click(); });
		await act(async () => { send(); send(); });
		assert.deepEqual(calls, [{ exerciseId: task.id, answer: "Save", assisted: true }]);
		assert.match(document.body.textContent!, /Retry the same request/);
		assert.equal(document.querySelector("fieldset")!.hasAttribute("disabled"), true);
		assert.deepEqual([...tab.values()], ["1"]);
		await act(async () => { send(); });
		assert.deepEqual(calls[1], calls[0]);
		assert.match(document.body.textContent!, /Not assessed · With a hint/);
		assert.match(document.body.textContent!, /Expected answer/);
		assert.equal(tab.size, 0);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
