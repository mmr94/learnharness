"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { LOCALE_COOKIE, translateUi, type UiLocale } from "@/lib/i18n";

type Translator = <T>(message: T, values?: Record<string, string | number>) => T;
const english: Translator = (message, values) => typeof message === "string" ? translateUi(message, "en", values) as typeof message : message;
const LocaleContext = createContext<{ locale: UiLocale; setLocale: (locale: UiLocale) => void; tr: Translator }>({ locale: "en", setLocale: () => {}, tr: english });

export function LocaleProvider({ initialLocale, children }: { initialLocale: UiLocale; children: ReactNode }) {
	const [locale, changeLocale] = useState(initialLocale);
	const setLocale = useCallback((next: UiLocale) => {
		if (next !== "en" && next !== "fr") return;
		changeLocale(next);
		document.documentElement.lang = next;
		document.cookie = `${LOCALE_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
		window.dispatchEvent(new CustomEvent("lh:locale-changed", { detail: { locale: next } }));
	}, []);
	const tr = useCallback<Translator>((message, values) => typeof message === "string" ? translateUi(message, locale, values) as typeof message : message, [locale]);
	const value = useMemo(() => ({ locale, setLocale, tr }), [locale, setLocale, tr]);
	return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale() { return useContext(LocaleContext); }
export function useTranslate() { return useLocale().tr; }
/** A fragment keeps native text/inline markup geometry unchanged. */
export function UiText({ text }: { text: ReactNode }) { return useTranslate()(text); }

export function LanguageSetting() {
	const { locale, setLocale, tr } = useLocale();
	return <div className="flex flex-wrap items-center justify-between gap-3 py-2">
		<label htmlFor="ui-language" className="font-prose">{tr("Interface language")}</label>
		<select id="ui-language" value={locale} onChange={event => setLocale(event.target.value as UiLocale)}
			className="min-h-11 rounded-md border border-border bg-background px-3 text-sm text-foreground">
			<option value="fr" lang="fr">Français</option><option value="en" lang="en">English</option>
		</select>
		<p className="w-full text-xs text-muted-foreground">{tr("Saved on this device. Your lessons and answers keep their original language.")}</p>
	</div>;
}
