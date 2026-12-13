import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { QuestionDock } from "../components/question-dock.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });

for (const kind of ["quiz", "explain", "practice"] as const) {
	test(`mobile ${kind} swaps the mic only for valid input and retains Stop throughout dictation`, async () => {
		const host = document.createElement("div"); document.body.append(host);
		const root = createRoot(host);
		const render = async ({ active = false, expanded = true, pending = false, mobile = true, preparing = false } = {}) => {
			const props = {
				expanded, preparing, onExpand() {}, onSubmit() { assert.fail("Editing must not submit"); },
				mobileDictation: mobile ? <button type="button" data-mic>{active ? "Stop" : "Start"}</button> : undefined,
				dictationActive: active,
			};
			await act(async () => root.render(kind === "practice"
				? <PracticeDock {...props} input={{ statement: "Problem" }} problemCallId="p" hasPendingInput={pending} />
				: <QuestionDock {...props} toolCallId="q" toolName={kind} hasPendingInput={() => pending}
					input={kind === "quiz"
						? { question: "Which?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "Because" }
						: { question: "Why?", correctAnswer: "Because" }} />));
		};
		const mic = () => host.querySelector("[data-mic]")?.textContent;
		const submit = () => host.querySelector('button[type="submit"], [data-testid="practice-send"]');
		const type = async (value: string) => {
			const field = host.querySelector<HTMLElement>("[data-file-path-input]")!;
			await act(async () => { field.textContent = value; field.dispatchEvent(new window.Event("input", { bubbles: true })); });
		};
		try {
			await render({ mobile: false }); assert.ok(submit()?.hasAttribute("disabled"));
			await render({ expanded: false }); assert.equal(mic(), undefined);
			await render(); assert.equal(mic(), "Start"); assert.equal(submit(), null);
			await render({ pending: true }); assert.equal(submit()?.hasAttribute("disabled"), false);
			await render(); await type("   "); assert.equal(mic(), "Start");
			await render({ active: true }); await type("Transcribed answer");
			assert.equal(mic(), "Stop"); assert.equal(submit(), null);
			await render();
			if (kind === "quiz") {
				assert.equal(mic(), "Start", "Thinking alone is not a selection");
				await act(async () => { host.querySelector<HTMLButtonElement>('[role="radio"]')!.click(); });
			}
			assert.equal(mic(), undefined); assert.equal(submit()?.hasAttribute("disabled"), false);
			await render({ preparing: true }); assert.ok(submit()?.hasAttribute("disabled"));
			await render({ active: true }); assert.equal(mic(), "Stop"); assert.equal(submit(), null);
			if (kind !== "quiz") {
				await render(); await type(""); assert.equal(mic(), "Start");
			}
		} finally { await act(async () => root.unmount()); host.remove(); }
	});
}
