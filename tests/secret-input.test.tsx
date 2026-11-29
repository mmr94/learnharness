import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { LocaleProvider } from "../components/i18n.tsx";
import { SecretInput } from "../components/ui/secret-input.tsx";

async function fixture(run: (f: {
	render: (children: React.ReactNode) => Promise<void>;
	input: () => HTMLInputElement;
	button: () => HTMLButtonElement;
	click: () => Promise<void>;
	type: (value: string) => Promise<void>;
	key: (target: HTMLElement, key: string) => Promise<void>;
}) => Promise<void>) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const globals = {
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement, Element: dom.window.Element,
		Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("#root")!);
	const input = () => document.querySelector<HTMLInputElement>("input")!;
	const button = () => document.querySelector<HTMLButtonElement>("button")!;
	try {
		await run({
			render: async children => { await act(async () => root.render(children)); },
			input, button,
			click: async () => { await act(async () => button().click()); },
			type: async value => { await act(async () => {
				const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
				if (setter) setter.call(input(), value); else input().value = value;
				input().dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			}); },
			key: async (target, key) => {
				const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
				Object.assign(event, { key });
				await act(async () => { target.dispatchEvent(event); });
			},
		});
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

it("masks secrets initially and exposes a localized, non-submitting visibility control", async () => fixture(async f => {
	await f.render(<LocaleProvider initialLocale="fr"><SecretInput id="provider-key" aria-label="Clé de test" defaultValue="fixture-only-value" /></LocaleProvider>);
	assert.equal(f.input().type, "password");
	assert.equal(f.input().getAttribute("aria-label"), "Clé de test");
	assert.equal(f.button().getAttribute("type"), "button");
	assert.equal(f.button().getAttribute("aria-label"), "Afficher la clé API");
	assert.equal(f.button().getAttribute("aria-controls"), "provider-key");
	assert.equal(f.button().getAttribute("aria-pressed"), "false");
	assert.equal((f.input().getAttribute("autocomplete") ?? f.input().getAttribute("autoComplete")), "off");
	await f.click();
	assert.equal(f.input().type, "text");
	assert.equal(f.button().getAttribute("aria-label"), "Masquer la clé API");
	assert.equal(f.button().getAttribute("aria-pressed"), "true");
	await f.click();
	assert.equal(f.input().type, "password");
	assert.equal(f.input().value, "fixture-only-value");
}));

it("forwards the native ref and change/Enter handlers without remounting or losing controlled input", async () => fixture(async f => {
	const ref = React.createRef<HTMLInputElement>();
	const changed: string[] = [], saved: string[] = [];
	let rerender!: () => void;
	function Field() {
		const [value, setValue] = React.useState("fixture-start");
		const [revision, setRevision] = React.useState(0);
		rerender = () => setRevision(n => n + 1);
		return <SecretInput ref={ref} aria-label="Fixture key" value={value} data-revision={revision}
			onChange={event => { changed.push(event.target.value); setValue(event.target.value); }}
			onKeyDown={event => { if (event.key === "Enter") saved.push(event.currentTarget.value); }} />;
	}
	await f.render(<Field />);
	const original = f.input();
	assert.equal(ref.current, original);
	await f.type("fixture-edited");
	assert.deepEqual(changed, ["fixture-edited"]);
	await f.click();
	assert.equal(f.input(), original);
	assert.equal(f.input().value, "fixture-edited");
	await act(async () => rerender());
	assert.equal(f.input(), original);
	assert.equal(ref.current, original);
	assert.equal(f.input().value, "fixture-edited");
	assert.equal(f.input().type, "text");
	await f.key(f.input(), "Enter");
	assert.deepEqual(saved, ["fixture-edited"]);
}));

it("blocks reveal while disabled, masks pending values, and does not restore reveal after enabling", async () => fixture(async f => {
	const render = (disabled: boolean) => f.render(<SecretInput disabled={disabled} value="fixture-only-value" readOnly aria-label="Fixture key" />);
	await render(false);
	await f.click();
	assert.equal(f.input().type, "text");
	await render(true);
	assert.equal(f.input().disabled, true);
	assert.equal(f.button().disabled, true);
	assert.equal(f.input().type, "password");
	assert.equal(f.button().getAttribute("aria-pressed"), "false");
	await f.click();
	assert.equal(f.input().type, "password");
	await render(false);
	assert.equal(f.input().type, "password");
	assert.equal(f.input().value, "fixture-only-value");
}));

it("keeps English fallback labels and prevents toggle keys from reaching lesson submission shortcuts", async () => fixture(async f => {
	let parentKeys = 0;
	await f.render(<div onKeyDown={() => { parentKeys++; }}><SecretInput aria-label="Fixture key" /></div>);
	assert.equal(f.button().getAttribute("aria-label"), "Show API key");
	assert.ok(f.input().id);
	assert.equal(f.button().getAttribute("aria-controls"), f.input().id);
	await f.key(f.button(), "Enter");
	await f.key(f.button(), " ");
	assert.equal(parentKeys, 0);
	await f.click();
	assert.equal(f.button().getAttribute("aria-label"), "Hide API key");
}));
