import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "../components/i18n.tsx";
import { ConceptList } from "../components/notions/concepts-screen.tsx";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import { conceptPage } from "../src/server/study/notions.ts";
import { createStudyHttpResponse } from "../src/server/study/http.ts";
import type { StudyRuntime } from "../src/server/study/runtime.ts";

const card = { id: "automatic", notion: "Save", question: "What is voltage?", answer: "A difference.", chatId: "course", messageId: "m:2", error: "Private learner text" };
const node: GraphNode = {
	id: "node", name: "Current", statement: "Current flows.", aliases: ["hidden alias"], createdAt: "2026-01-01",
	provenance: [{ chatId: "removed", messageId: "m1" }, { chatId: "course", messageId: "m3" }],
};
const status = { pending: 1, failed: 0 };
const ids = (id: string) => new Set(id === "course" ? ["m3"] : []);

test("the concepts projection pages across live cards and graph statements without exposing raw observations or deleted sources", () => {
	const cards = [card, { ...card, id: "other" }];
	const nodes = [node, { ...node, id: "graph_only", provenance: [{ chatId: "removed", messageId: "m1" }] }];
	const first = conceptPage({ limit: 3 }, cards, nodes, ids, status);
	assert.deepEqual(first.items.map(item => item.id), ["automatic", "other", "node"]);
	assert.deepEqual(first.items[2]?.source, { chatId: "course", messageId: "m3" });
	assert.doesNotMatch(JSON.stringify(first), /Private learner text|hidden alias|removed/);
	const last = conceptPage({ offset: 3, limit: 3 }, cards, nodes, ids, status);
	assert.deepEqual(last.items.map(item => item.id), ["graph_only"]);
	assert.equal(last.items[0]?.source, undefined);
	const fallback = conceptPage({}, null, nodes, ids, status);
	assert.equal(fallback.cardsUnavailable, true);
	assert.equal(fallback.total, 2);
});

test("French concepts retain authored text and point to the exact source message", () => {
	const { items } = conceptPage({}, [card], [node], ids, status);
	const html = renderToStaticMarkup(<LocaleProvider initialLocale="fr"><ConceptList items={items} /></LocaleProvider>);
	assert.match(html, /Save/);
	assert.match(html, /Afficher la réponse/);
	assert.match(html, /href="\/chat\/course#message-m%3A2"/);
	assert.match(html, /href="\/chat\/course#message-m3"/);
});

test("concept search matches visible names across cards and graph before pagination", () => {
	const cards = [...Array.from({ length: 21 }, (_, index) => ({ ...card, id: String(index) })), { ...card, notion: "Électricité" }];
	const nodes = [node, { ...node, id: "graph_only", name: "Circuit électrique" }];
	const matching = conceptPage({ search: " ELECTRI ", limit: 1 }, cards, nodes, ids, status);
	assert.equal(matching.total, 2);
	assert.equal(matching.items[0]?.id, "automatic");
	const second = conceptPage({ search: "électri", offset: 1, limit: 1 }, cards, nodes, ids, status);
	assert.equal(second.items[0]?.id, "graph_only");
	assert.equal(second.items[0]?.source?.messageId, "m3");
	for (const search of ["hidden alias", "A difference.", "Private learner text"]) {
		assert.equal(conceptPage({ search }, cards, nodes, ids, status).total, 0);
	}
	assert.equal(conceptPage({ search: "courant" }, null, nodes, ids, status).cardsUnavailable, true);
});

test("the concepts API accepts only bounded same-origin reads and never accepts a profile selector", async () => {
	let calls = 0;
	const serve = createStudyHttpResponse({ getRuntime: () => ({
		listConcepts(page: { limit?: number; offset?: number }) { calls++; return conceptPage(page, [card], [node], ids, status); },
	} as unknown as StudyRuntime) });
	const url = "http://localhost/api/study/notions";
	assert.equal((await serve(new Request(url, { headers: { Origin: "https://example.com" } }))).status, 403);
	for (const query of ["?accountId=other", "?limit=101", "?offset=1&offset=2", "?search=a&search=b", "?search=" + "a".repeat(501)]) {
		assert.equal((await serve(new Request(url + query))).status, 400);
	}
	assert.equal(calls, 0);
	const response = await serve(new Request(url + "?offset=1&limit=1"));
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.equal((await response.json()).items[0].id, node.id);
	const filtered = await serve(new Request(url + "?search=current"));
	assert.equal(filtered.status, 200);
	assert.equal((await filtered.json()).items[0].id, node.id);
});
