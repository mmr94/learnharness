import french from "./locales/fr.json";

export const UI_LOCALES = ["en", "fr"] as const;
export type UiLocale = (typeof UI_LOCALES)[number];
export const LOCALE_COOKIE = "lh-locale";
export function uiLocale(value: unknown, fallback: UiLocale = "fr"): UiLocale {
	return value === "en" || value === "fr" ? value : fallback;
}

const catalogs: Record<UiLocale, Record<string, string>> = { en: {}, fr: french };
/** Only application-authored messages enter this function. Never translate
 * learner content, model responses, code, paths, IDs, or persisted records. */
export function translateUi(message: string, locale: UiLocale, values?: Record<string, string | number>): string {
	// Inline JSX often splits prose at a link or an emphasis span. Catalog
	// keys exclude boundary whitespace; preserve it in the rendered result.
	const catalog = catalogs[locale];
	const exact = Object.hasOwn(catalog, message) ? catalog[message] : undefined;
	const trimmed = message.trim();
	const entry = exact ?? (Object.hasOwn(catalog, trimmed) ? catalog[trimmed] : undefined);
	const translated = entry === undefined ? message : exact !== undefined ? entry
		: `${message.slice(0, message.indexOf(trimmed))}${entry}${message.slice(message.indexOf(trimmed) + trimmed.length)}`;
	return values ? translated.replace(/\{(\w+)\}/g, (match, key: string) => Object.hasOwn(values, key) ? String(values[key]) : match) : translated;
}

export function localeTag(locale: UiLocale): string { return locale === "fr" ? "fr-FR" : "en-GB"; }
