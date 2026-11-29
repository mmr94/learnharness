import type { CodeHighlighterPlugin, HighlightResult } from "@streamdown/code";

// GitHub Light inks that fall below 4.5:1 on the app's warm code surfaces.
// Keep their hue, the theme's other inks and all --shiki-dark styles intact.
const LIGHT_INKS: Readonly<Record<string, string>> = {
	"#d73a49": "#c12736",
	"#22863a": "#1e7432",
	"#6a737d": "#5e666f",
	"#e36209": "#a84907",
};

function readableInk(color: string | undefined): string | undefined {
	return color === undefined ? undefined : LIGHT_INKS[color.toLowerCase()] ?? color;
}

function readableLightTokens(result: HighlightResult): HighlightResult {
	return {
		...result,
		tokens: result.tokens.map(line => line.map(token => ({
			...token,
			...(token.color === undefined ? {} : { color: readableInk(token.color) }),
			...(token.htmlStyle ? { htmlStyle: {
				...token.htmlStyle,
				...(token.htmlStyle.color === undefined ? {} : { color: readableInk(token.htmlStyle.color)! }),
			} } : {}),
		}))),
	};
}

/** Project the public highlighter result, never its shared token cache. */
export function withReadableLightCode(plugin: CodeHighlighterPlugin): CodeHighlighterPlugin {
	return {
		...plugin,
		highlight(options, callback) {
			if (options.themes[0] !== "github-light") return plugin.highlight(options, callback);
			const result = plugin.highlight(options, callback ? highlighted => callback(readableLightTokens(highlighted)) : undefined);
			return result === null ? null : readableLightTokens(result);
		},
	};
}
