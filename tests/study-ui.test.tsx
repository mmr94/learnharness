import React, { act, type ReactNode } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { LocaleProvider, useLocale } from "../components/i18n.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import { StudyRequestError, type StudyRequestOptions } from "../lib/study-client.ts";
import type { StudySheet, StudySheetContent } from "../src/core/study.ts";
import { clearStudySheetDraft, readStudySheetDraft, sameSheetContent, writeStudySheetDraft } from "../components/study/drafts.ts";
import { SheetEditorForm, validateSheetDraft } from "../components/study/sheet-editor.tsx";
import { SheetContentView, studySourceHref } from "../components/study/sheet-content.tsx";
import { safeStudyReturnTo } from "../components/study/study-detail.tsx";
import { StudyLibrary } from "../components/study/study-library.tsx";
import { CheckpointPanel } from "../components/study/checkpoint-panel.tsx";
import { parseStudyLibraryQuery } from "../components/study/library-query.ts";
import { useStudyResource, type StudyRequester } from "../components/study/common.tsx";

const content: StudySheetContent = {
	title: "Review", objective: "Understand voltage", essentialIdea: "A potential difference.", method: "    const literal = 'Save';\n    return literal;",
	workedExample: "A 3 V supply.", pitfalls: ["A pitfall with\na literal second line."], recallQuestion: "What is voltage?", transferExercise: "Compare two supplies.",
};
const sheet: StudySheet = {
	id: "sheet_fixture", sheetId: "sheet_fixture", checkpointId: "checkpoint_fixture", chatId: "lesson_fixture", nodeId: "node-1", version: 1, revision: 2,
	sourceDigest: "a".repeat(64), createdAt: "2026-11-29T00:00:00.000Z", updatedAt: "2026-11-29T00:00:00.000Z", origin: "generated", content, cardDrafts: [],
	source: { schemaVersion: 1, chatId: "lesson_fixture", nodeId: "node-1", nodeTitle: "Save", edges: [], sourceDigest: "a".repeat(64), capturedAt: "2026-11-29T00:00:00.000Z", evidence: [{ id: "evidence_fixture", kind: "explanation", messageId: "native_message", text: "Review" }] },
};

function memoryStorage() {
	const values = new Map<string, string>();
	return { values, get length() { return values.size; }, key(index: number) { return [...values.keys()][index] ?? null; }, getItem(key: string) { return values.get(key) ?? null; }, setItem(key: string, value: string) { values.set(key, value); }, removeItem(key: string) { values.delete(key); } };
}

async function fixture(run: (f: {
	document: Document; storage: ReturnType<typeof memoryStorage>; render: (children: ReactNode) => Promise<void>;
	type: (node: HTMLInputElement | HTMLTextAreaElement, text: string) => Promise<void>; click: (node: HTMLElement) => Promise<void>; submit: () => Promise<void>;
}) => Promise<void>) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const storage = memoryStorage();
	const location = { protocol: "https:", href: "https://study-fixture.invalid/study", pathname: "/study", search: "" };
	Object.assign(dom.window, { localStorage: storage, sessionStorage: storage, location, getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, rangeCount: 0 }) });
	const globals = { React, window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
		localStorage: storage, sessionStorage: storage, location, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async () => { throw new Error("No actual request is allowed in a study UI fixture"); },
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModal = installModalDom(dom);
	Object.assign(dom.window.HTMLElement.prototype, {
		attachEvent(this: HTMLElement, type: string, listener: EventListener) { this.addEventListener(type.replace(/^on/, ""), listener); },
		detachEvent(this: HTMLElement, type: string, listener: EventListener) { this.removeEventListener(type.replace(/^on/, ""), listener); },
	});
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	const router = { bfcacheId: "study-ui", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const render = async (children: ReactNode) => { await act(async () => root.render(<AppRouterContext.Provider value={router}><PathnameContext.Provider value="/study"><InteractionLayersProvider><SidebarProvider>{children}</SidebarProvider></InteractionLayersProvider></PathnameContext.Provider></AppRouterContext.Provider>)); };
	try {
		await run({ document: dom.document, storage, render,
			type: async (node, text) => { await act(async () => {
				node.focus();
				const prototype = node.tagName === "TEXTAREA" ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
				const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
				if (setter) setter.call(node, text); else node.value = text;
				const property = new dom.window.Event("propertychange", { bubbles: true });
				Object.assign(property, { propertyName: "value" }); node.dispatchEvent(property);
				node.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
				// React's Node-loaded legacy input fallback observes keyup;
				// the same fixture focus shim is used by the modal tests.
				const keyup = new dom.window.Event("keyup", { bubbles: true });
				Object.assign(keyup, { key: "a" }); node.dispatchEvent(keyup);
			}); },
			click: async node => { await act(async () => { node.click(); }); },
			submit: async () => { await act(async () => { dom.document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); }); },
		});
	} finally {
		await act(async () => root.unmount());
		await new Promise(resolve => setTimeout(resolve, 5));
		restoreModal();
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
}

test("sheet validation accepts optional pitfalls and keeps code and authored names literal", () => {
	assert.deepEqual(validateSheetDraft({ ...content, pitfalls: [] }), {});
	assert.deepEqual(validateSheetDraft({ ...content, title: " " }), { title: "This field is required." });
	const html = renderToStaticMarkup(<LocaleProvider initialLocale="fr"><SheetContentView content={content} /></LocaleProvider>);
	assert.ok(html.includes("Save"));
	assert.ok(html.includes("return literal"));
	assert.equal(content.method, "    const literal = 'Save';\n    return literal;");
});

test("draft storage is same-tab, bounded and failure tolerant", () => {
	const storage = memoryStorage();
	const draft = { schemaVersion: 1 as const, sheetId: sheet.id, baseRevision: sheet.revision, content };
	assert.equal(writeStudySheetDraft(draft, storage), true);
	assert.deepEqual(readStudySheetDraft(sheet.id, storage), draft);
	assert.equal(readStudySheetDraft("another_sheet", storage), null);
	assert.equal([...storage.values.keys()][0], "lh.studySheetDraft.sheet_fixture");
	clearStudySheetDraft(sheet.id, storage);
	assert.equal(readStudySheetDraft(sheet.id, storage), null);
	assert.equal(writeStudySheetDraft(draft, { getItem() { return null; }, setItem() { throw Error("denied"); }, removeItem() {} }), false);
	storage.setItem("lh.studySheetDraft.sheet_fixture", '{"schemaVersion":1,"sheetId":"sheet_fixture","baseRevision":2,"content":{}}');
	assert.equal(readStudySheetDraft(sheet.id, storage), null);
});

test("source links use native message identities and return URLs stay within the study library", () => {
	assert.equal(studySourceHref(sheet.source, "native question/1"), "/chat/lesson_fixture#message-native%20question%2F1");
	assert.equal(safeStudyReturnTo("/study?search=voltage&offset=20"), "/study?search=voltage&offset=20");
	for (const value of ["//evil.invalid/study", "https://evil.invalid/study", "/api/chats", "/study#other", "javascript:bad()", "/study\\evil"]) assert.equal(safeStudyReturnTo(value), "/study", value);
	assert.deepEqual(parseStudyLibraryQuery({ offset: "bad", tab: "wrong", archived: "true", search: ["Save"] }), { search: "Save", chatId: "", archived: true, offset: 0, tab: "sheets" });
});

test("editor keeps typed values and original CAS revision after a failed save and a locale change", async () => fixture(async f => {
	let changeLocale!: (locale: "fr" | "en") => void;
	const attempts: Array<{ content: StudySheetContent; revision: number }> = [];
	function Switch() { changeLocale = useLocale().setLocale; return null; }
	await f.render(<LocaleProvider initialLocale="en"><Switch /><SheetEditorForm sheet={sheet} onCancel={() => {}} onSave={async (value, revision) => { attempts.push({ content: value, revision }); throw new StudyRequestError("conflict", "fixture conflict", 409); }} /></LocaleProvider>);
	const title = f.document.querySelector<HTMLInputElement>("form input")!;
	await f.type(title, "My literal Review");
	assert.equal(title.value, "My literal Review");
	await f.submit();
	assert.equal(attempts.length, 1);
	assert.equal(attempts[0]!.revision, 2);
	assert.equal(attempts[0]!.content.title, "My literal Review");
	assert.deepEqual(attempts[0]!.content.pitfalls, content.pitfalls, "editing the title must not split a multiline pitfall");
	assert.equal(title.value, "My literal Review");
	assert.ok(f.document.querySelector("[role='alert']"));
	await act(async () => changeLocale("fr"));
	assert.equal(f.document.querySelector<HTMLInputElement>("form input")!.value, "My literal Review");
	assert.equal(readStudySheetDraft(sheet.id, f.storage)?.content.title, "My literal Review");
}));

test("restoring a stale draft never upgrades its CAS revision silently", async () => fixture(async f => {
	writeStudySheetDraft({ schemaVersion: 1, sheetId: sheet.id, baseRevision: 1, content: { ...content, title: "Earlier draft" } }, f.storage);
	let expected: number | undefined;
	await f.render(<LocaleProvider initialLocale="en"><SheetEditorForm sheet={sheet} onCancel={() => {}} onSave={async (_value, revision) => { expected = revision; throw new StudyRequestError("conflict", "fixture conflict", 409); }} /></LocaleProvider>);
	const restore = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Restore draft")!;
	assert.ok(restore);
	await f.click(restore);
	assert.equal(f.document.querySelector<HTMLInputElement>("form input")!.value, "Earlier draft");
	await f.submit();
	assert.equal(expected, 1);
	assert.equal(f.document.querySelector<HTMLInputElement>("form input")!.value, "Earlier draft");
}));

test("a pending save is submitted once and clears the draft only after acknowledgement", async () => fixture(async f => {
	let calls = 0, done!: () => void;
	await f.render(<SheetEditorForm sheet={sheet} onCancel={() => {}} onSave={async () => { calls++; await new Promise<void>(resolve => { done = resolve; }); }} />);
	await f.type(f.document.querySelector<HTMLInputElement>("form input")!, "Saved title");
	await act(async () => {
		for (let index = 0; index < 2; index++) f.document.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
	});
	assert.equal(calls, 1);
	assert.ok(readStudySheetDraft(sheet.id, f.storage));
	await act(async () => done());
	assert.equal(readStudySheetDraft(sheet.id, f.storage), null);
}));

test("cleared private drafts are not recreated during editor cleanup", async () => fixture(async f => {
	await f.render(<SheetEditorForm sheet={sheet} onCancel={() => {}} onSave={async () => {}} />);
	await f.type(f.document.querySelector<HTMLInputElement>("form input")!, "Private draft");
	assert.ok(readStudySheetDraft(sheet.id, f.storage));
	clearStudySheetDraft(sheet.id, f.storage);
	await f.render(<p>Signed out</p>);
	assert.equal(readStudySheetDraft(sheet.id, f.storage), null);
}));

test("late query responses and old mutation replacements cannot replace a new resource", async () => fixture(async f => {
	const pending = new Map<string, { resolve: (value: { name: string }) => void; signal?: AbortSignal }>();
	const request: StudyRequester = <T,>(path: string, options: StudyRequestOptions = {}) => new Promise<T>(resolve => { pending.set(path, { resolve: value => resolve(value as T), signal: options.signal }); });
	let oldReplace!: (value: { name: string }) => void;
	function Probe({ path }: { path: string }) { const state = useStudyResource<{ name: string }>(path, request); if (path === "one") oldReplace = state.replace; return <output>{state.data?.name ?? "loading"}</output>; }
	await f.render(<Probe path="one" />);
	await f.render(<Probe path="two" />);
	assert.equal(pending.get("one")?.signal?.aborted, true);
	await act(async () => { pending.get("two")!.resolve({ name: "new value" }); });
	await act(async () => { pending.get("one")!.resolve({ name: "old response" }); oldReplace({ name: "old mutation" }); });
	assert.equal(f.document.querySelector("output")!.textContent, "new value");
}));

test("an empty library is actionable and a failed list read exposes retry without making a model request", async () => fixture(async f => {
	let fail = true;
	const calls: string[] = [];
	const request: StudyRequester = async <T,>(path: string) => {
		calls.push(path);
		if (path.startsWith("sheets?") && fail) throw new StudyRequestError("network_error", "fixture offline");
		return { items: [], total: 0, offset: 0, limit: 20 } as T;
	};
	await f.render(<StudyLibrary initialQuery={parseStudyLibraryQuery({})} request={request} lessons={[]} />);
	assert.ok(f.document.querySelector("[role='alert']"));
	fail = false;
	const retry = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("Try again"))!;
	await f.click(retry);
	assert.ok(f.document.body.textContent?.includes("Your practical sheets start with a lesson"));
	assert.ok([...f.document.querySelectorAll<HTMLAnchorElement>("a")].some(link => link.textContent === "Open a lesson" && link.getAttribute("href") === "/"));
	assert.equal(calls.some(path => path === "generations"), false, "reads never start generation");
}));

test("comparison of sheet content preserves whitespace and multiline code", () => {
	assert.equal(sameSheetContent(content, { ...content, method: content.method.trim() }), false);
	assert.equal(sameSheetContent(content, { ...content, pitfalls: ["A pitfall with", "a literal second line."] }), false);
});

test("a persisted checkpoint stays confirmed when its automatic generation cannot be queued", async () => fixture(async f => {
	let confirmed = false, confirmations = 0;
	const request: StudyRequester = async <T,>(path: string) => {
		if (path.endsWith("/confirm")) {
			confirmations++;
			confirmed = true;
			return { id: sheet.checkpointId, revision: 2, status: "confirmed", source: sheet.source, proposedAt: sheet.createdAt, confirmedAt: sheet.updatedAt, generationProblem: { code: "generation_unavailable", message: "The checkpoint was confirmed, but its practical sheet could not be queued. Retry sheet generation from this checkpoint." } } as T;
		}
		return { chatId: sheet.chatId, title: "Fixture lesson", nodes: [{ nodeId: sheet.nodeId, title: "Save", hasEvidence: true, sheet: null, checkpoint: { id: sheet.checkpointId, revision: confirmed ? 2 : 1, status: confirmed ? "confirmed" : "proposed", source: sheet.source, proposedAt: sheet.createdAt } }] } as T;
	};
	await f.render(<CheckpointPanel chatId={sheet.chatId} request={request} />);
	const confirm = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Confirm step")!;
	assert.ok(confirm);
	await f.click(confirm);
	assert.equal(confirmations, 1);
	assert.ok(f.document.querySelector("[role='alert']")?.textContent?.includes("was confirmed"));
	assert.equal([...f.document.querySelectorAll("button")].some(button => button.textContent === "Confirm step"), false);
	assert.ok([...f.document.querySelectorAll<HTMLAnchorElement>("a")].some(link => link.textContent === "Create practical sheet"));
	const refresh = [...f.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Try again")!;
	await f.click(refresh);
	assert.equal(confirmations, 1, "refreshing the warning must never replay checkpoint confirmation");
}));
