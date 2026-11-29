import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "../components/i18n.tsx";
import { ThinkingMenuList, ModelMenuList, FontMenuList } from "../components/settings/model-menu.tsx";
import { SearchMenuList } from "../components/settings/search-menu-list.tsx";
import { dictationLanguageLabel } from "../components/dictation-language.tsx";
import { claudeCodeStatusLabel } from "../components/settings/claude-code-status.tsx";
import { updateStatusText } from "../components/settings/update-settings.tsx";
import { subscriptionNotice, subscriptionDisconnectCopy } from "../components/settings/subscription-connections.tsx";

const french = (children: React.ReactNode) => renderToStaticMarkup(<LocaleProvider initialLocale="fr">{children}</LocaleProvider>);

describe("settings localization boundaries", () => {
	it("translates thinking labels without changing provider IDs or callback values", () => {
		const html = french(<ThinkingMenuList levels={["off", "high"]} effectiveLevel="high" onPick={() => {}} />);
		assert.match(html, /thinking-option-off/);
		assert.match(html, /thinking-option-high/);
		assert.match(html, /désactivé/i);
		assert.match(html, /élevé/i);
	});

	it("translates empty/loading menus and keeps model names authored by the provider", () => {
		const empty = french(<SearchMenuList items={[]} itemKey={(v: string) => v} searchTerms={v => [v]} isSelected={() => false} onPick={() => {}} renderItem={v => v} searchTestid="search" listTestid="list" optionTestid={v => v} placeholder="Search models…" loading="Loading models…" empty="No models match." />);
		assert.match(empty, /Rechercher des modèles/);
		assert.match(empty, /Aucun modèle/);
		const html = french(<ModelMenuList models={[{ provider: "fixture", id: "Settings", name: "Settings", input: ["text"], contextWindow: 8192, maxTokens: 4096, reasoning: false, cost: null, supportedLevels: ["off"] }]} effectiveId="Settings" onPick={() => {}} />);
		assert.match(html, />Settings<\/span>/);
		assert.match(html, /fixture · Settings/);
	});

	it("translates font actions while preserving a custom font name", () => {
		const html = french(<FontMenuList families={["Settings"]} effectiveFamily={null} onPick={() => {}} footer="Your installed fonts" />);
		assert.match(html, /polices installées/i);
		assert.match(html, />Settings<\/span>/);
	});

	it("formats model prices in French while keeping their USD denomination", () => {
		const html = french(<ModelMenuList models={[{ provider: "fixture", id: "fixture-model", name: "Fixture model", reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 4096, cost: { input: 1.25, output: 0.5, cacheRead: 0, cacheWrite: 0 }, supportedLevels: ["off"] }]} effectiveId="fixture-model" onPick={() => {}} />);
		assert.match(html, /1,25/);
		assert.match(html, /\$US/);
	});

	it("preserves language aliases and Chinese dialect/script distinctions", () => {
		assert.equal(dictationLanguageLabel({ code: "en-US", label: "English (en-US)" }, "fr"), "Anglais (en-US)");
		assert.match(dictationLanguageLabel({ code: "zh-HK", label: "Chinese (Cantonese, Traditional)" }, "fr"), /cantonais.*traditionnel/i);
		assert.match(dictationLanguageLabel({ code: "zh-Hans", label: "Chinese (Mandarin, Simplified) (zh-Hans)" }, "fr"), /mandarin.*simplifié.*\(zh-Hans\)/i);
		assert.equal(dictationLanguageLabel({ code: "en-US", label: "English (en-US)" }, "en"), "English (en-US)");
	});

	it("formats live version status by locale without changing the helper's English contract", () => {
		const installation = { state: "meets-minimum", version: "2.1.300", minimumVersion: "2.1.259" } as const;
		assert.equal(claudeCodeStatusLabel(installation), "Version 2.1.300 · meets minimum");
		assert.match(claudeCodeStatusLabel(installation, "fr"), /2\.1\.300/);
		assert.doesNotMatch(claudeCodeStatusLabel(installation, "fr"), /meets minimum/);
		assert.equal(updateStatusText({ status: "downloading", version: "0.7.0", revision: 1 }), "Downloading version 0.7.0…");
		assert.match(updateStatusText({ status: "downloading", version: "0.7.0", revision: 1 }, "fr")!, /Téléchargement.*0\.7\.0/);
	});

	it("translates subscription notices while preserving provider identity and the no-API-fallback rule", () => {
		const notice = subscriptionNotice("GitHub Copilot", true, "fr");
		assert.match(notice, /GitHub Copilot/);
		assert.match(notice, /machine.*LearnHarness/);
		assert.match(notice, /jamais.*clé API|aucun.*clé API|sans.*clé API|ne.*clé API/i);
		assert.doesNotMatch(notice, /Your prompts/);
		assert.match(subscriptionDisconnectCopy("GitHub Copilot", true, "fr"), /GitHub Copilot/);
		assert.match(subscriptionDisconnectCopy("GitHub Copilot", true, "fr"), /abonnement/);
	});
});
