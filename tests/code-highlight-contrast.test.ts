import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { code, type CodeHighlighterPlugin, type HighlightOptions, type HighlightResult } from "@streamdown/code";
import { withReadableLightCode } from "../components/ai-elements/code-contrast";
import { resolveTheme, themeVars } from "../src/core/themes";

function luminance(hex: string): number {
	const channels = [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
		.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
	return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(ink: string, surface: string): number {
	const values = [luminance(ink), luminance(surface)].sort((a, b) => a - b);
	return (values[1]! + 0.05) / (values[0]! + 0.05);
}

const options: HighlightOptions = { code: "const valeur = 42;\n", language: "cpp", themes: ["github-light", "github-dark"] };

function sample(): HighlightResult {
	return {
		fg: "#24292e;--shiki-dark:#e1e4e8",
		bg: "#fff;--shiki-dark-bg:#24292e",
		rootStyle: "color:var(--existing-root-ink)",
		tokens: [[
			{ content: "const", offset: 0, fontStyle: 2, htmlStyle: { color: "#D73A49", "--shiki-dark": "#F97583", "font-weight": "bold" } },
			{ content: " valeur ", offset: 5, color: "#22863a", bgColor: "#fff", fontStyle: 1 },
			{ content: "= ", offset: 13, htmlStyle: { color: "#6A737D", "--shiki-dark": "#6A737D" } },
			{ content: "42;\n", offset: 15, htmlStyle: { color: "#E36209", "--shiki-dark": "#79B8FF" } },
			{ content: "unchanged", offset: 20, htmlStyle: { color: "#FAFBFC", "background-color": "#0366D6", "--shiki-dark": "#FAFBFC" } },
		]],
	};
}

function highlighter(highlight: CodeHighlighterPlugin["highlight"]): CodeHighlighterPlugin {
	return { name: "shiki", type: "code-highlighter", getSupportedLanguages: () => ["cpp"], getThemes: () => options.themes, supportsLanguage: language => language === "cpp", highlight };
}

describe("readable light code — public highlighter contract", () => {
	it("clones cached tokens and styles while preserving content, metadata, backgrounds and dark inks", () => {
		const cached = sample();
		const before = structuredClone(cached);
		const base = highlighter(received => { assert.equal(received, options); return cached; });
		const plugin = withReadableLightCode(base);
		const result = plugin.highlight(options)!;
		assert.notEqual(result, cached);
		assert.notEqual(result.tokens, cached.tokens);
		assert.notEqual(result.tokens[0], cached.tokens[0]);
		for (let index = 0; index < cached.tokens[0]!.length; index++) {
			const original = cached.tokens[0]![index]!;
			const token = result.tokens[0]![index]!;
			assert.notEqual(token, original);
			assert.equal(token.content, original.content);
			assert.equal(token.offset, original.offset);
			assert.equal(token.fontStyle, original.fontStyle);
			assert.equal(token.bgColor, original.bgColor);
			assert.equal(token.htmlStyle?.["--shiki-dark"], original.htmlStyle?.["--shiki-dark"]);
			assert.equal(token.htmlStyle?.["background-color"], original.htmlStyle?.["background-color"]);
			if (original.htmlStyle) assert.notEqual(token.htmlStyle, original.htmlStyle);
		}
		assert.equal(result.fg, cached.fg);
		assert.equal(result.bg, cached.bg);
		assert.equal(result.rootStyle, cached.rootStyle);
		assert.equal(result.tokens[0]![0]!.htmlStyle?.["font-weight"], "bold");
		assert.equal(result.tokens[0]![4]!.htmlStyle?.color, "#FAFBFC", "inverse text keeps its own contrasting background");
		assert.deepEqual(cached, before, "the shared highlighter cache must never be mutated");
		assert.deepEqual(plugin.highlight(options), result, "cached calls produce the same projection");
		assert.equal(plugin.getThemes, base.getThemes);
		assert.equal(plugin.supportsLanguage, base.supportsLanguage);
	});

	it("projects async callbacks and preserves the not-ready null result without inventing a callback", () => {
		const cached = sample();
		let pending: ((result: HighlightResult) => void) | undefined;
		const plugin = withReadableLightCode(highlighter((received, callback) => {
			assert.equal(received, options);
			pending = callback;
			return null;
		}));
		assert.equal(plugin.highlight(options), null);
		assert.equal(pending, undefined);
		let called = 0;
		assert.equal(plugin.highlight(options, result => {
			called++;
			assert.notEqual(result, cached);
			assert.notEqual(result.tokens[0]![0]!.htmlStyle?.color, cached.tokens[0]![0]!.htmlStyle?.color);
			assert.equal(result.tokens[0]![0]!.htmlStyle?.["--shiki-dark"], "#F97583");
		}), null);
		assert.equal(called, 0);
		pending!(cached);
		assert.equal(called, 1);
		assert.equal(cached.tokens[0]![0]!.htmlStyle?.color, "#D73A49");
	});

	it("leaves custom or dark-first themes and callback identity alone", () => {
		const cached = sample();
		const callback = () => {};
		const customOptions = { ...options, themes: ["github-dark", "github-dark"] as HighlightOptions["themes"] };
		const plugin = withReadableLightCode(highlighter((received, next) => {
			assert.equal(received, customOptions);
			assert.equal(next, callback);
			return cached;
		}));
		assert.equal(plugin.highlight(customOptions, callback), cached);
	});

	it("keeps the adjusted inks above 4.5:1 on the four measured light code surfaces", () => {
		const result = withReadableLightCode(highlighter(() => sample())).highlight(options)!;
		// Browser-computed color-mix(in oklab, background 96%, black) values
		// for Catppuccin Latte, Rosé Pine Dawn, Ivory and Pastel respectively.
		const surfaces = ["#e2e4e8", "#ede7e1", "#edece8", "#e5e3dc"];
		for (const token of result.tokens[0]!.slice(0, 4)) {
			const ink = token.htmlStyle?.color ?? token.color!;
			for (const surface of surfaces) assert.ok(contrast(ink, surface) >= 4.5, `${ink} on ${surface}`);
		}
	});

	it("works with the installed Shiki plugin for its async load and later cached result", { timeout: 5000 }, async () => {
		const plugin = withReadableLightCode(code);
		const input: HighlightOptions = { code: "// Light contrast contract\nconst measuredValue = 317;\nreturn measuredValue;", language: "cpp", themes: code.getThemes() };
		const projected = await new Promise<HighlightResult>(resolve => {
			const cached = plugin.highlight(input, resolve);
			if (cached) resolve(cached);
		});
		const raw = code.highlight(input)!;
		assert.ok(raw);
		assert.deepEqual(plugin.highlight(input), projected);
		assert.equal(projected.tokens.map(line => line.map(token => token.content).join("")).join("\n"), input.code);
		assert.equal(projected.tokens[0]![0]!.htmlStyle?.color, "#5e666f");
		assert.equal(raw.tokens[0]![0]!.htmlStyle?.color, "#6A737D");
		assert.equal(projected.tokens[0]![0]!.htmlStyle?.["--shiki-dark"], raw.tokens[0]![0]!.htmlStyle?.["--shiki-dark"]);
		assert.equal(projected.tokens[1]![0]!.htmlStyle?.color, "#c12736");
	});
});

for (const id of ["ivory", "catppuccin-latte"]) {
	it(`${id} secondary text clears 4.5:1 on its canonical page, card and hover surfaces`, () => {
		const theme = resolveTheme(id);
		const css = themeVars(theme.colors, theme.mode);
		for (const name of ["--background", "--card", "--accent"]) {
			assert.ok(contrast(css["--muted-foreground"]!, css[name]!) >= 4.5, name);
		}
	});
}
