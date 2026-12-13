import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { LocaleProvider } from "../components/i18n.tsx";
import { SidebarProvider, StudyNavigationLink, useSidebar } from "../components/sidebar.tsx";
import { firstSourceStepParts, StudySessionCheckpoints } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import { StudyGenerationSettings } from "../components/settings/study-generation-settings.tsx";
import { Toggle } from "../components/settings/controls.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { installModalDom } from "./modal-dom.ts";
import { studyRequest, StudyRequestError } from "../lib/study-client.ts";
import type { StudyPreferences } from "../src/core/study.ts";
import { firstSourceTextParts } from "../src/core/session-navigation.ts";
import { projectView } from "../src/core/view.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

let root: Root | undefined;
let restore: (() => void) | undefined;
const originalFetch = globalThis.fetch;

function fixture() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const globals = { React, window: dom.window, self: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModal = installModalDom(dom);
	restore = () => {
		restoreModal();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	root = createRoot(document.querySelector("#root")!);
	return {
		dom,
		async render(children: React.ReactNode) { await act(async () => { root!.render(<InteractionLayersProvider>{children}</InteractionLayersProvider>); }); },
		async click(element: HTMLElement) { await act(async () => { element.focus(); element.click(); }); },
	};
}

afterEach(async () => {
	await act(async () => root?.unmount()); root = undefined;
	await new Promise(resolve => setTimeout(resolve, 5));
	restore?.(); restore = undefined;
	globalThis.fetch = originalFetch;
});

function element<T extends HTMLElement = HTMLElement>(selector: string): T {
	const found = document.querySelector<T>(selector);
	assert(found, `Missing ${selector}`);
	return found;
}

it("keeps practical sheets and quick review distinct, with nested routes marked in their owning library", () => {
	(globalThis as Record<string, unknown>).React = React;
	for (const [path, active] of [["/study", true], ["/study/sheet_1", true], ["/studying", false], ["/review", false]] as const) {
		const { document } = parseHTML(renderToStaticMarkup(<LocaleProvider initialLocale="fr"><StudyNavigationLink destination="sheets" pathname={path} onNavigate={() => {}} /></LocaleProvider>));
		const link = document.querySelector("a")!;
		assert.equal(link.getAttribute("href"), "/study");
		assert.equal(link.textContent, "Fiches pratiques");
		assert.equal(link.getAttribute("aria-current"), active ? "page" : null);
	}
	const { document } = parseHTML(renderToStaticMarkup(<StudyNavigationLink destination="review" pathname="/review/session_1" onNavigate={() => {}} />));
	assert.equal(document.querySelector("a")?.getAttribute("href"), "/review");
	assert.equal(document.querySelector("a")?.textContent, "Quick review");
	assert.equal(document.querySelector("a")?.getAttribute("aria-current"), "page");
});

it("uses the canonical mobile close action without rewriting the desktop preference", async () => {
	const f = fixture();
	const storage = new Map<string, string>();
	Object.assign(f.dom.window, {
		matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
		localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
	});
	let sidebar!: ReturnType<typeof useSidebar>;
	function Navigation() {
		sidebar = useSidebar();
		return <StudyNavigationLink destination="review" pathname="/chat/example" onNavigate={sidebar.close} />;
	}
	await f.render(<SidebarProvider><Navigation /></SidebarProvider>);
	await act(async () => sidebar.toggle());
	assert.equal(sidebar.mobile, true);
	assert.equal(sidebar.open, true);
	await f.click(element("a[href='/review']"));
	assert.equal(sidebar.open, false);
	assert.equal(storage.has("lh:sidebar-open"), false);
});

it("does not mount checkpoint content until the companion is opened and preserves trigger focus when closing", async () => {
	const f = fixture();
	let mounts = 0, cleanups = 0;
	function Panel() { React.useEffect(() => { mounts++; return () => { cleanups++; }; }, []); return <p>Fixture checkpoint</p>; }
	await f.render(<StudySessionCheckpoints><Panel /></StudySessionCheckpoints>);
	const trigger = element<HTMLButtonElement>("[data-slot='collapsible-trigger']");
	assert.equal(trigger.getAttribute("aria-expanded"), "false");
	assert.equal(mounts, 0);
	await f.click(trigger);
	assert.equal(trigger.getAttribute("aria-expanded"), "true");
	assert.equal(mounts, 1);
	assert.match(document.body.textContent!, /Fixture checkpoint/);
	await f.click(trigger);
	assert.equal(trigger.getAttribute("aria-expanded"), "false");
	assert.equal(cleanups, 1);
	assert.equal(document.activeElement, trigger);
});

it("anchors tool-only native question sources once without replacing their prose anchors", () => {
	const teacher = (id: string, content: unknown[]) => ({ id, role: "assistant", content, stopReason: "stop", timestamp: 0, provider: "fixture", model: "fixture" }) as LhMessage;
	const messages = projectView([
		teacher("source-prose", [{ type: "toolCall", id: "same-call", name: "quiz", arguments: {} }, { type: "text", text: "Source passage" }]),
		teacher("source-question", [{ type: "toolCall", id: "same-call", name: "quiz", arguments: {} }]),
		teacher("source-question-2", [{ type: "toolCall", id: "same-call", name: "recall", arguments: {} }]),
	]);
	assert.equal(messages.length, 1, "consecutive native messages share one rendered assistant group");
	assert(messages[0]);
	const steps = firstSourceStepParts(messages);
	assert.deepEqual([...steps.keys()], ["source-question", "source-question-2"]);
	assert.equal(firstSourceTextParts(messages).has("source-prose"), true);
	assert.equal(steps.get("source-question")?.type, "step-start");
	assert.equal(steps.get("source-question")?.sourceMessageId, "source-question");
	messages[0].parts.push({ type: "step-start", sourceMessageId: "source-question" });
	assert.equal(firstSourceStepParts(messages).get("source-question"), steps.get("source-question"), "a repeated source cannot acquire a duplicate DOM anchor");
});

it("retains the shared switch semantics for touch and compact callers, including native disabling", async () => {
	const f = fixture();
	const changes: boolean[] = [];
	await f.render(<><Toggle label="Touch fixture" touchTarget checked={false} onChange={next => changes.push(next)} /><Toggle label="Compact fixture" checked disabled onChange={next => changes.push(next)} /></>);
	const touch = element<HTMLButtonElement>("button[aria-label='Touch fixture']");
	const compact = element<HTMLButtonElement>("button[aria-label='Compact fixture']");
	assert.equal(touch.getAttribute("role"), "switch");
	assert.equal(touch.getAttribute("aria-checked"), "false");
	assert.equal(compact.getAttribute("aria-checked"), "true");
	assert.equal(compact.disabled, true);
	await f.click(touch);
	await f.click(compact);
	assert.deepEqual(changes, [true]);
});

it("keeps automatic reviews independent of sheets, with explicit opt-in and immediate opt-out", async () => {
	const f = fixture();
	let saved = { revision: 1, enabled: false };
	const writes: unknown[] = [];
	const request: typeof studyRequest = async <T,>(path: string, options?: Parameters<typeof studyRequest>[1]) => {
		assert.equal(path, "/micro-preferences");
		if (options?.method) {
			assert.equal(options.method, "PUT");
			writes.push(options.body);
			saved = { revision: saved.revision + 1, enabled: !saved.enabled };
		}
		return structuredClone(saved) as T;
	};
	await f.render(<LocaleProvider initialLocale="fr"><StudyGenerationSettings kind="micro" request={request} /></LocaleProvider>);
	const toggle = element<HTMLButtonElement>("button[aria-label='Préparer mes révisions automatiquement']");
	await f.click(toggle);
	assert.equal(writes.length, 0);
	const dialog = element("[data-testid='micro-review-confirmation']");
	assert.match(dialog.textContent!, /arrière-plan.*exercices.*réponses écrites.*correction.*frais/);
	await f.click(Array.from(dialog.querySelectorAll("button")).find(button => button.textContent === "Activer les révisions automatiques")!);
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	await f.click(toggle);
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	assert.deepEqual(writes, [{ expectedRevision: 1, enabled: true }, { expectedRevision: 2, enabled: false }]);
});

it("waits for explicit cost confirmation and a canonical save before enabling automatic sheets", async () => {
	const f = fixture();
	let saved: StudyPreferences = { revision: 4, automaticGeneration: false };
	const writes: unknown[] = [];
	let acknowledge!: () => void;
	const request: typeof studyRequest = async <T,>(_path: string, options = {}) => {
		if ((options as { method?: string }).method === "PATCH") {
			writes.push((options as { body?: unknown }).body);
			await new Promise<void>(resolve => { acknowledge = resolve; });
			saved = { revision: 5, automaticGeneration: true };
		}
		return structuredClone(saved) as T;
	};
	await f.render(<LocaleProvider initialLocale="fr"><StudyGenerationSettings request={request} models={{ cheap: { model: { provider: "custom", id: "Review" } } }} /></LocaleProvider>);
	const toggle = element<HTMLButtonElement>("button[role='switch']");
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	assert.match(document.body.textContent!, /custom \/ Review/);
	await f.click(toggle);
	assert.equal(writes.length, 0);
	const dialog = element("[data-testid='study-generation-confirmation']");
	assert.match(dialog.textContent!, /quota|forfait|facturation|frais/i);
	const cancel = Array.from(dialog.querySelectorAll("button")).find(button => button.textContent === "Annuler")!;
	await f.click(cancel);
	assert.equal(writes.length, 0);
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	await f.click(toggle);
	const enable = element<HTMLButtonElement>("[data-testid='study-generation-confirmation'] button[aria-busy]");
	await f.click(enable);
	assert.equal(writes.length, 1);
	assert.deepEqual(writes[0], { expectedRevision: 4, automaticGeneration: true });
	assert.equal(toggle.getAttribute("aria-checked"), "false", "intent is not a saved value");
	assert.equal(enable.disabled, true);
	await f.click(enable);
	assert.equal(writes.length, 1);
	await act(async () => acknowledge());
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	assert.equal(document.querySelector("[data-testid='study-generation-confirmation']"), null);
});

it("reconciles an uncertain write with a read before another toggle can run", async () => {
	const f = fixture();
	let saved: StudyPreferences = { revision: 8, automaticGeneration: true };
	let writes = 0;
	const request: typeof studyRequest = async <T,>(_path: string, options = {}) => {
		if ((options as { method?: string }).method === "PATCH") {
			writes++;
			saved = { revision: 9, automaticGeneration: false };
			throw new StudyRequestError("network_error", "fixture response lost", 0, undefined, true);
		}
		return structuredClone(saved) as T;
	};
	await f.render(<StudyGenerationSettings request={request} />);
	const toggle = element<HTMLButtonElement>("button[role='switch']");
	await f.click(toggle);
	assert.equal(writes, 1);
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	assert.equal(toggle.disabled, true);
	assert.match(element("[role='alert']").textContent!, /could not be confirmed/);
	await f.click(toggle);
	assert.equal(writes, 1);
	const reload = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Reload saved setting")!;
	await f.click(reload);
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	assert.equal(toggle.disabled, false);
	assert.equal(document.querySelector("[role='alert']"), null);
	assert.equal(writes, 1);
});

it("keeps a concurrent preference change authoritative and requires a fresh read after conflict", async () => {
	const f = fixture();
	let saved: StudyPreferences = { revision: 12, automaticGeneration: true };
	let writes = 0;
	const request: typeof studyRequest = async <T,>(_path: string, options = {}) => {
		if ((options as { method?: string }).method === "PATCH") {
			writes++;
			saved = { revision: 13, automaticGeneration: true };
			throw new StudyRequestError("conflict", "fixture concurrent write", 409);
		}
		return structuredClone(saved) as T;
	};
	await f.render(<StudyGenerationSettings request={request} />);
	const toggle = element<HTMLButtonElement>("button[role='switch']");
	await f.click(toggle);
	assert.equal(toggle.disabled, true);
	assert.match(element("[role='alert']").textContent!, /another window/);
	assert.equal(writes, 1);
	const reload = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Reload saved setting")!;
	await f.click(reload);
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	assert.equal(toggle.disabled, false);
	assert.equal(writes, 1, "a conflict never silently resubmits the user's toggle");
});

it("reuses the shared notification channel and only refreshes preferences for relevant changes", async () => {
	const f = fixture();
	let reads = 0, connections = 0, closes = 0;
	let resync!: () => void;
	const handlers = new Map<string, (data: string) => void>();
	const source: NotifySource = { close() { closes++; }, onOpen(callback) { resync = callback; }, onEvent(name, callback) { handlers.set(name, callback); } };
	const connect = () => { connections++; return source; };
	const request: typeof studyRequest = async <T,>() => { reads++; return { revision: reads, automaticGeneration: false } as T; };
	await f.render(<ServerEventsProvider connect={connect}><StudyGenerationSettings request={request} /></ServerEventsProvider>);
	assert.equal(reads, 1);
	assert.equal(connections, 1);
	await act(async () => handlers.get("study-changed")!(JSON.stringify({ area: "reviews" })));
	assert.equal(reads, 1, "another review does not interrupt an unrelated setting");
	await act(async () => handlers.get("study-changed")!(JSON.stringify({ area: "preferences" })));
	assert.equal(reads, 2);
	await act(async () => resync());
	assert.equal(reads, 3);
	await f.render(<p>closed</p>);
	assert.equal(closes, 1);
});

it("keeps study and reminder settings in General and uses existing model/provider sections", async () => {
	const f = fixture();
	globalThis.fetch = async input => {
		const target = String(input);
		if (target === "/api/settings") return Response.json({ settings: { version: 1, models: {} } });
		if (target === "/api/study/preferences") return Response.json({ revision: 0, automaticGeneration: false });
		if (target === "/api/study/micro-preferences") return Response.json({ revision: 1, enabled: false });
		if (target === "/api/study/reminders") return Response.json({ availability: "account_unavailable", preferences: { enabled: false, timeZone: "Europe/Paris", timeHHmm: null, days: [1], quietHours: null, locale: "en", snoozedUntil: null }, preferencesRevision: 0, devices: [], pendingCount: 0, lastAcceptedAt: null });
		if (target === "/api/models") return Response.json({ models: [], slots: {}, providers: [] });
		if (target === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (target === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
		if (target === "/api/search") return Response.json({ available: false });
		return Response.json({});
	};
	await f.render(<SettingsDialogBody onClose={() => {}} initialSection="general" />);
	assert(element("[data-testid='section-general']"));
	assert(element("[data-testid='study-generation-settings']"));
	assert(element("[data-testid='micro-review-settings']"));
	assert.match(document.body.textContent!, /Review reminders/);
	const chooseModels = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Choose models")!;
	await f.click(chooseModels);
	assert.equal(element("[data-testid='settings-nav-agent']").getAttribute("aria-current"), "true");
	assert.equal(document.querySelector("a[href^='/settings']"), null);
});
