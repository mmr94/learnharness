import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { LocaleProvider } from "../components/i18n.tsx";
import { MobileTabs, MobileToday, MobileTodayTitle, SessionListProvider, TodayPlan } from "../components/mobile-learning.tsx";
import { ConceptList } from "../components/notions/concepts-screen.tsx";
import { StudyNavigationLink } from "../components/sidebar.tsx";
import type { CoachPlan, StudyConcept } from "../src/core/index.ts";

const plan: CoachPlan = {
	tasks: [{ id: "e", cardId: "a", notion: "Save", kind: "open", prompt: "Describe a risk.", hint: "Think about a failure.", createdAt: 1 }],
	concepts: [{ name: "Save", cardIds: ["a"], level: "developing", independent: 1, attempts: 3, lastAt: 2, nextAt: 3, related: ["Undo"] }],
	due: 2, newAvailable: 4, minutes: 5, mistakes: 0, preparing: false, nextLesson: "Compare two approaches.",
};

function render(children: React.ReactNode, locale: "fr" | "en" = "fr") {
	return parseHTML(renderToStaticMarkup(<LocaleProvider initialLocale={locale}>{children}</LocaleProvider>)).document;
}

test("the course library owns the four mobile tabs over a lesson, another tab or a plugin", () => {
	for (const pathname of ["/", "/chat/a", "/review", "/coach", "/notions", "/plugins/flashcards/library"]) {
		const view = render(<MobileTabs pathname={pathname} libraryOpen />);
		assert.equal(view.querySelectorAll("nav a").length, 4);
		assert.equal(view.querySelectorAll("a[aria-current=page]").length, 1);
		assert.equal(view.querySelector("a[aria-current=page]")?.textContent, "Apprendre");
		assert.equal(view.querySelector("nav[data-lesson], a[href='/chat/new']"), null);
	}
	const cards = render(<MobileTabs pathname="/plugins/flashcards/library" />);
	assert.equal(cards.querySelectorAll("nav a").length, 4);
	assert.equal(cards.querySelectorAll("nav a[aria-current=page]").length, 1);
	assert.equal(cards.querySelector("nav a[aria-current=page]")?.textContent, "Réviser");
	for (const pathname of ["/plugins/drawing-pad/canvas", "/plugins/flashcards/other"]) {
		assert.equal(render(<MobileTabs pathname={pathname} />).querySelectorAll("nav").length, 0);
	}
	const original = render(<MobileTabs pathname="/chat/a" obscured />);
	assert.ok(original.querySelector("nav[data-lesson][aria-hidden=true][inert]"));
	assert.equal(original.querySelector("[data-testid=mobile-tabs]"), null);
	const today = render(<MobileTabs pathname="/" />, "en");
	assert.equal(today.querySelector("a[aria-current=page]")?.textContent, "Today");
	assert.equal(today.querySelector("a[aria-haspopup=dialog]")?.textContent, "Learn");
});

test("Today keeps the graph, review and first-run setup available without a second composer", () => {
	const root = render(<SessionListProvider>
		<MobileTodayTitle />
		<MobileToday setup={<button data-testid="setup-cta">Setup</button>} />
	</SessionListProvider>);
	assert.equal(root.querySelector("h1")?.textContent, "Aujourd’hui");
	assert.equal(root.querySelector("a[href='/?view=graph']")?.textContent, "Graphe");
	const pending = root.querySelector("[data-testid=today-plan-loading][aria-busy=true]");
	assert.ok(pending);
	assert.deepEqual(Array.from(pending.querySelectorAll("dd"), el => el.textContent), ["—", "—", "—"]);
	assert.equal(root.querySelectorAll("[data-testid=today-plan]").length, 0);
	assert.equal(root.querySelector("a[href='/review?minutes=3']")?.textContent, "Réviser 3 min");
	assert.ok(root.querySelector("[data-testid=setup-cta]"));
	assert.equal(root.querySelector("form, a[href='/chat/new']"), null);
});

test("the daily plan presents real workload and authored content without grading or translating the prompts", () => {
	const ready = render(<TodayPlan plan={plan} />);
	assert.equal(ready.querySelector("a[href='/coach']")?.textContent, "Commencer ma séance");
	assert.deepEqual(Array.from(ready.querySelectorAll("dd"), el => el.textContent), ["2", "4", "0"]);
	assert.match(ready.toString(), /Environ 5 min/);
	assert.match(ready.toString(), /Save/);
	assert.match(ready.toString(), /Compare two approaches/);
	assert.doesNotMatch(ready.toString(), /Describe a risk/);
	const empty = render(<TodayPlan plan={{ ...plan, tasks: [], minutes: 0, due: 0, newAvailable: 0, nextLesson: null }} />, "en");
	assert.equal(empty.querySelector("a"), null);
	assert.match(empty.toString(), /No reviews are due/);
	assert.doesNotMatch(empty.toString(), /0 min/);
});

test("progress is linked by card identity, never inferred from identical lesson or graph labels", () => {
	const entry: StudyConcept = { kind: "automatic", id: "a", name: "Save", question: "Why?", answer: "Because.", source: { chatId: "chat", messageId: "m" } };
	const view = render(<ConceptList plan={plan} items={[entry, { ...entry, id: "b" }, { kind: "graph", id: "a", name: "Save", statement: "Save" }]} />);
	assert.equal(view.querySelectorAll("[data-level]").length, 1);
	assert.equal(view.querySelector("[data-level=developing] span")?.textContent, "En consolidation");
	assert.match(view.toString(), /Réussites sans indice : 1/);
	assert.match(view.toString(), /Notions étudiées ensemble.*Undo/);
	assert.equal(view.querySelectorAll("a[href='/coach']").length, 1);
});

test("the desktop sidebar exposes both coach destinations and marks only its current page", () => {
	const links = render(<>{(["coach", "notions"] as const).map(destination =>
		<StudyNavigationLink key={destination} destination={destination} pathname="/coach" onNavigate={() => {}} />)}</>);
	assert.equal(links.querySelector("a[aria-current=page]")?.textContent, "Séance du jour");
	assert.equal(links.querySelector("a[href='/notions']")?.textContent, "Notions");
});
