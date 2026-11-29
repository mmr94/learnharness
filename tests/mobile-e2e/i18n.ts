// Read the public UI catalogue through Node rather than the Next JSON loader.
import fs from "node:fs";
import type { UiLocale } from "../../lib/i18n";

const french = JSON.parse(fs.readFileSync(new URL("../../lib/locales/fr.json", import.meta.url), "utf8")) as Record<string, string>;

export function translateUi(message: string, locale: UiLocale, values?: Record<string, string | number>): string {
	const catalog: Record<string, string> = locale === "fr" ? french : {};
	const exact = Object.hasOwn(catalog, message) ? catalog[message] : undefined;
	const trimmed = message.trim();
	const entry = exact ?? (Object.hasOwn(catalog, trimmed) ? catalog[trimmed] : undefined);
	const translated = entry === undefined ? message : exact !== undefined ? entry
		: `${message.slice(0, message.indexOf(trimmed))}${entry}${message.slice(message.indexOf(trimmed) + trimmed.length)}`;
	return values ? translated.replace(/\{(\w+)\}/g, (match, key: string) => Object.hasOwn(values, key) ? String(values[key]) : match) : translated;
}

export type { UiLocale };
