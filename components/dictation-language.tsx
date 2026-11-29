"use client";
import { UiText, useLocale, useTranslate } from "@/components/i18n";
import { localeTag, translateUi, type UiLocale } from "@/lib/i18n";


import { useEffect, useRef, useState } from "react";
import { DICTATION_LANGUAGES, type DictationLanguage } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { SettingsMenuTrigger, SettingsRow } from "@/components/settings/controls";
import { SearchMenuList } from "@/components/settings/search-menu-list";
import { useDictationActive } from "@/components/dictation-state";
import { useDictationLanguage } from "@/components/dictation-preference";

type LanguagePreference = ReturnType<typeof useDictationLanguage>;

/** Provider language codes stay unchanged; only the human-facing name is
 * translated. Preserve explicit Cantonese/Mandarin and script distinctions. */
export function dictationLanguageLabel(item: { code: string; label: string }, locale: UiLocale): string {
	if (locale === "en") return item.label;
	const suffix = ` (${item.code})`;
	const aliased = item.label.endsWith(suffix);
	const name = aliased ? item.label.slice(0, -suffix.length) : item.label;
	return `${translateUi(name, locale)}${aliased ? suffix : ""}`;
}

export function DictationLanguageSetting() {
	const tr = useTranslate();
	const preference = useDictationLanguage();
	const active = useDictationActive();
	return <SettingsRow label={tr("Language")} testid="row-dictation-language" dimmed={active}>
		<DictationLanguagePicker preference={preference} disabled={active} />
	</SettingsRow>;
}

function DictationLanguagePicker({ preference, disabled }: {
	preference: LanguagePreference;
	disabled: boolean;
}) {
	const tr = useTranslate();
	const { locale } = useLocale();
	const { language, saving, error, load, save } = preference;
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const interactions = useInteractionLayers();
	const languages = DICTATION_LANGUAGES.map(item => ({ ...item, displayLabel: dictationLanguageLabel(item, locale) }))
		.sort((a, b) => a.code === "multi" ? -1 : b.code === "multi" ? 1 : a.displayLabel.localeCompare(b.displayLabel, localeTag(locale)));
	const label = languages.find((item) => item.code === language)?.displayLabel ?? "—";

	useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== triggerRef.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target as Element;
			if (target instanceof Element && target.closest('[data-testid="dictation-language-menu"]')) return;
			if (!triggerRef.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions]);
	const pick = async (code: DictationLanguage) => {
		if (disabled || saving || language === undefined) return;
		if (await save(code)) {
			setOpen(false);
			if (interactions.isElementEligible(triggerRef.current) || interactions.isPopupOrigin(triggerRef.current)) triggerRef.current?.focus();
		}
	};

	return <>
		<Hint label={error ? tr(error) : tr("Dictation language: {value0}", { value0: label })} side="top">
			<SettingsMenuTrigger
				ref={triggerRef}
				value={label}
				data-testid="dictation-language"
				aria-label={tr("Dictation language: {value0}", { value0: label })}
				aria-expanded={open && !disabled}
				disabled={disabled || saving}
				onClick={() => {
					setOpen((value) => !value);
					if (language === undefined) void load().catch(() => {});
				}}
				className="min-w-20 max-w-[65%]"
			/>
		</Hint>
		{open && !disabled && <MenuShell
			anchorRef={triggerRef}
			testid="dictation-language-menu"
			onClose={(reason) => { setOpen(false); if (reason === "escape") triggerRef.current?.focus(); return "closed"; }}
			preferredSide="down"
			menuClass="flex w-72 max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
		>
			<div onKeyDown={(event) => {
				if (event.key === "Enter") {
					// Empty search results must not submit the composer, but a
					// focused option button still needs Enter's native click.
					if (event.target instanceof HTMLInputElement) event.preventDefault();
					event.stopPropagation();
				}
			}}>
				{error && <div role="alert" className="mb-1.5 text-destructive"><UiText text={error} /></div>}
				<SearchMenuList
					items={languages}
					itemKey={(item) => item.code}
					searchTerms={(item) => [item.code, item.label, item.displayLabel]}
					isSelected={(item) => item.code === language}
					onPick={(item) => { void pick(item.code); }}
					disabled={saving || language === undefined}
					searchTestid="dictation-language-search"
					listTestid="dictation-language-list"
					optionTestid={(item) => `dictation-language-${item.code}`}
					ariaLabel={tr("Search dictation languages")}
					placeholder={tr("Search languages…")}
					empty="No languages match."
					renderItem={(item) => <span className="text-card-foreground">{item.displayLabel}</span>}
				/>
			</div>
		</MenuShell>}
	</>;
}
