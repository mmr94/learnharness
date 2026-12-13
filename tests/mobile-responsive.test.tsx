import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { SidebarProvider, useSidebar } from "../components/sidebar.tsx";

/** Exercise preference/state transitions, not CSS strings. No providers or
 * learning records are touched; real Chromium layout is verified separately. */
test("mobile navigation is transient and preserves the desktop sidebar preference", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const storage = new Map<string, string>();
	let narrow = true;
	const listeners = new Set<() => void>();
	const viewportListeners = new Map<string, Set<() => void>>();
	const emitViewport = (type: string) => { for (const notify of viewportListeners.get(type) ?? []) notify(); };
	const viewportListenerCount = () => [...viewportListeners.values()].reduce((count, callbacks) => count + callbacks.size, 0);
	const viewport = {
		height: 844,
		offsetTop: 0,
		scale: 1,
		addEventListener(type: string, listener: () => void) {
			const callbacks = viewportListeners.get(type) ?? new Set<() => void>();
			callbacks.add(listener); viewportListeners.set(type, callbacks);
		},
		removeEventListener(type: string, listener: () => void) { viewportListeners.get(type)?.delete(listener); },
	};
	const media = {
		get matches() { return narrow; },
		addEventListener(_type: string, listener: () => void) { listeners.add(listener); },
		removeEventListener(_type: string, listener: () => void) { listeners.delete(listener); },
	};
	Object.assign(dom.window, {
		matchMedia: () => media,
		innerHeight: 844,
		visualViewport: viewport,
		localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
	});
	const globals = { React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	let navigation!: ReturnType<typeof useSidebar>;
	function Probe() {
		navigation = useSidebar();
		return <output>{`${navigation.mobile}:${navigation.open}`}</output>;
	}
	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		await act(async () => root.render(<SidebarProvider><Probe /></SidebarProvider>));
		assert.equal(navigation.mobile, true);
		assert.equal(navigation.open, false, "a phone starts with its reading area unobstructed");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-height"), "844px");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "0px");
		assert.equal(viewportListenerCount(), 2, "both resize and a moving visible origin are observed");
		for (const offset of [38, -22]) {
			viewport.offsetTop = offset;
			emitViewport("scroll");
			assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "0px", "edge bounce cannot move a full-height shell");
		}
		viewport.height = 866;
		emitViewport("resize");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-height"), "844px", "overscroll cannot stretch the shell past the layout viewport");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "0px");
		assert.equal(dom.document.documentElement.hasAttribute("data-lh-keyboard"), false);
		viewport.height = 411;
		viewport.offsetTop = 303;
		emitViewport("resize");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-height"), "411px", "all mobile shell consumers receive the reduced visible height");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "303px");
		assert.equal(dom.document.documentElement.hasAttribute("data-lh-keyboard"), true);
		viewport.offsetTop = 470;
		emitViewport("scroll");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "433px", "keyboard panning cannot push the bottom past the layout viewport");
		viewport.offsetTop = 165;
		emitViewport("scroll");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "165px", "origin changes without a resize remain visible");
		viewport.scale = 2;
		viewport.height = 205.5;
		viewport.offsetTop = 500;
		emitViewport("resize"); emitViewport("scroll");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-height"), "411px", "pinch zoom does not shrink the application a second time");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "165px", "pinch panning remains browser-owned");
		viewport.scale = 1;
		viewport.height = 844;
		viewport.offsetTop = 0;
		emitViewport("resize");
		await act(async () => navigation.toggle());
		assert.equal(navigation.open, true);
		assert.equal(storage.has("lh:sidebar-open"), false, "mobile toggles never rewrite desktop preference");
		await act(async () => navigation.close());
		assert.equal(navigation.open, false);
		await act(async () => { narrow = false; for (const notify of listeners) notify(); });
		assert.equal(navigation.mobile, false);
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-height"), "", "the mobile height leaves with mobile mode");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "", "the mobile origin leaves with mobile mode");
		assert.equal(viewportListenerCount(), 0, "desktop does not retain visual viewport listeners");
		assert.equal(navigation.open, true, "desktop restores its default open preference");
		await act(async () => navigation.toggle());
		assert.equal(navigation.open, false);
		assert.equal(storage.get("lh:sidebar-open"), "0");
		await act(async () => { narrow = true; for (const notify of listeners) notify(); });
		await act(async () => navigation.toggle());
		assert.equal(navigation.open, true);
		await act(async () => { narrow = false; for (const notify of listeners) notify(); });
		assert.equal(navigation.open, false, "mobile open state does not reopen an intentionally closed desktop sidebar");
		await act(async () => { narrow = true; for (const notify of listeners) notify(); });
		assert.equal(viewportListenerCount(), 2);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
	assert.equal(listeners.size, 0, "responsive listeners leave with the provider");
	assert.equal(viewportListenerCount(), 0, "visual viewport listeners leave with the provider");
	assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-height"), "");
	assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-mobile-top"), "");
});
