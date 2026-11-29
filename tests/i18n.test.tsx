import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { LocaleProvider, UiText, useLocale } from "../components/i18n.tsx";
import { translateUi, uiLocale } from "../lib/i18n.ts";
import { DeleteSessionBody, folderDeleteCopy } from "../components/delete-session-dialog.tsx";
import { formatTokens, formatUsd } from "../components/usage-format.ts";
import { FilePathChip } from "../components/file-path-chip.tsx";
import { CitationChip } from "../components/citation-chip.tsx";
import { DemoOutputCard } from "../components/artifacts/demo-card.tsx";
import { HostMarkdown } from "../components/host-markdown.tsx";

test("locale validation and translation preserve inline spacing, literal values, and unknown messages", () => {
	assert.equal(uiLocale("fr"), "fr");
	assert.equal(uiLocale("en"), "en");
	assert.equal(uiLocale("../../other"), "fr");
	assert.equal(uiLocale(null, "en"), "en");
	assert.equal(translateUi(" Settings ", "fr"), " Réglages ");
	assert.equal(translateUi("\nSettings\t", "fr"), "\nRéglages\t");
	assert.equal(translateUi("Settings", "en"), "Settings");
	assert.equal(translateUi("Private learner phrase {value}", "fr", { value: "Settings" }), "Private learner phrase Settings");
	assert.equal(translateUi("{value} / {missing}", "fr", { value: 0 }), "0 / {missing}");
	assert.equal(translateUi("{value}", "en", { value: "{second}" }), "{second}");
	for (const key of ["constructor", "__proto__", "toString"]) assert.equal(translateUi(key, "fr"), key);
	assert.equal(translateUi("{constructor}", "fr", {}), "{constructor}");
});

test("server renders isolate locale per tree and never translate learner prose or code", () => {
	const screen = (locale: "en" | "fr") => renderToStaticMarkup(
		<LocaleProvider initialLocale={locale}><button><UiText text="Settings" /></button>
			<p data-learner="">Settings</p><code>const title = "Settings";</code>
		</LocaleProvider>,
	);
	const french = screen("fr");
	assert.match(french, /<button>Réglages<\/button>/);
	assert.match(french, /<p data-learner="">Settings<\/p>/);
	assert.match(french, /const title = &quot;Settings&quot;;/);
	assert.match(screen("en"), /<button>Settings<\/button>/);
	assert.match(screen("fr"), /<button>Réglages<\/button>/);
	assert.equal(renderToStaticMarkup(<UiText text="Settings" />), "Settings", "standalone existing fixtures retain their English default");
});

test("an open folder confirmation derives grammatical copy from source counts for either locale", () => {
	const copy = folderDeleteCopy({ sessions: 2, subfolders: 1, notes: 1, parentName: "Settings" });
	const screen = (locale: "fr" | "en") => renderToStaticMarkup(<LocaleProvider initialLocale={locale}>
		<DeleteSessionBody chat={{ id: "folder", title: "Settings" }} copy={copy} traces={false} busy={false} failure={null}
			onTraces={() => {}} onClose={() => {}} onRun={() => {}} />
	</LocaleProvider>);
	const french = screen("fr");
	assert.match(french, /2 sessions et 1 sous-dossier/);
	assert.match(french, /« Settings »/);
	assert.match(french, />Settings<\/code>/, "the folder title is learner-authored content");
	assert.doesNotMatch(french, /This permanently removes/);
	assert.match(screen("en"), /the 2 sessions and 1 subfolder inside/);
	assert.match(copy.body, /This permanently removes/, "display localization never rewrites canonical source copy");
});

test("French number presentation retains USD and the original numeric amount", () => {
	assert.equal(formatTokens(12345, "fr-FR"), "12,3k");
	assert.equal(formatTokens(12345), "12.3k");
	assert.match(formatUsd(1.25, "fr-FR"), /1,25.*\$US/);
	assert.equal(formatUsd(1.25), "$1.25");
});

test("real file, citation, demo, and Markdown renderers preserve content that collides with UI messages", () => {
	const html = renderToStaticMarkup(<LocaleProvider initialLocale="fr">
		<FilePathChip path="/tmp/Save" />
		<CitationChip citation={{ version: 1, chatId: "c", messageId: "m", text: "Review", start: 0, end: 6, prefix: "", suffix: "" }} variant="transcript" />
		<DemoOutputCard output={{ title: "Save", html: "<p>Review</p>" }} />
		<HostMarkdown text="![Save](https://example.invalid/image.png)" />
	</LocaleProvider>);
	const doc = parseHTML(`<html><body>${html}</body></html>`).document;
	assert.equal(doc.querySelector('[role="img"]')?.getAttribute("aria-label"), "/tmp/Save");
	assert.match(doc.querySelector('[role="img"]')?.textContent ?? "", /Save/);
	assert.equal(doc.querySelector('[data-testid="citation-chip"] button')?.textContent, "Review");
	assert.match(doc.querySelector('[data-testid="citation-chip"] button')?.getAttribute("aria-label") ?? "", /Review$/);
	assert.match(doc.querySelector('[data-testid="demo-card"]')?.textContent ?? "", /Save/);
	const markdown = renderToStaticMarkup(<LocaleProvider initialLocale="fr"><HostMarkdown text="![Save](https://example.invalid/image.png)" /></LocaleProvider>);
	assert.match(markdown, /Save/, "blocked external images retain their original alternative text");
	assert.doesNotMatch(markdown, /<img|Enregistrer/, "localization must not weaken the remote-image guard");
	assert.doesNotMatch(doc.querySelector('[data-testid="demo-card"] .tracking-wide.text-foreground')?.textContent ?? "", /Enregistrer/);
});

test("changing UI language updates labels and plugin notification without remounting an in-progress answer", async () => {
	const dom = parseHTML("<html lang='fr'><body><div id='root'></div></body></html>");
	const replacements = {
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		CustomEvent: dom.window.CustomEvent, location: { protocol: "https:" },
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	let notification: unknown;
	dom.window.addEventListener("lh:locale-changed", event => { notification = (event as CustomEvent).detail; });
	function Screen() {
		const { locale, setLocale, tr } = useLocale();
		const [draft, setDraft] = useState("Settings: my original answer");
		return <><button onClick={() => setLocale(locale === "fr" ? "en" : "fr")}>{tr("Settings")}</button>
			<input value={draft} onChange={event => setDraft(event.target.value)} />
		</>;
	}
	const root = createRoot(dom.document.getElementById("root")!);
	try {
		await act(async () => root.render(<LocaleProvider initialLocale="fr"><Screen /></LocaleProvider>));
		const answer = dom.document.querySelector("input")!;
		assert.equal(dom.document.querySelector("button")!.textContent, "Réglages");
		await act(async () => { dom.document.querySelector("button")!.click(); });
		assert.equal(dom.document.querySelector("button")!.textContent, "Settings");
		assert.equal(dom.document.querySelector("input"), answer, "language changes do not replace the editor");
		assert.equal(answer.getAttribute("value"), "Settings: my original answer");
		assert.equal(dom.document.documentElement.lang, "en");
		assert.match(dom.document.cookie, /lh-locale=en; Path=\/; Max-Age=31536000; SameSite=Lax; Secure/);
		assert.deepEqual(notification, { locale: "en" });
		await act(async () => { dom.document.querySelector("button")!.click(); });
		assert.equal(dom.document.querySelector("button")!.textContent, "Réglages");
		assert.equal(dom.document.querySelector("input"), answer);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
});
