"use client";
import { UiText, useTranslate } from "@/components/i18n";


import { RefreshCw, Settings } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection, Toggle } from "./controls";

export const PLUGIN_TRUST_WARNING = "Only enable plugins you trust. Plugins run trusted local code with broad file and network access; they are not sandboxed. A broken plugin may require restarting LearnHarness.";

export function PluginsSection({ onOpenSettings, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; origin?: "core" | "community" }) {
	const tr = useTranslate();
	const { manager, snapshot } = usePlugins();
	const core = origin === "core";
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	return <SettingsSection title={tr(core ? "Core plugins" : "Community plugins")} testid={core ? "section-core-plugins" : "section-plugins"}>
		{!core && <>
		<p className="font-prose text-sm text-muted-foreground">{PLUGIN_TRUST_WARNING}</p>
		<details data-testid="plugin-install-help" className="text-xs text-muted-foreground">
			<summary className="w-fit cursor-pointer list-none text-muted-foreground underline underline-offset-2 hover:text-foreground [&::-webkit-details-marker]:hidden"><UiText text={"How to install a plugin"} /></summary>
			<ol className="mt-2 list-decimal space-y-2 pl-5">
				<li><UiText text={"Clone or copy the plugin into the directory below, using its plugin ID as the folder name."} /></li>
				<li><UiText text={"For source projects, follow the repository’s dependency setup and run "} /><code><UiText text={"npm run build"} /></code><UiText text={". Prebuilt packages already contain "} /><code><UiText text={"dist/manifest.json"} /></code><UiText text={" and need no build."} /></li>
				<li><UiText text={"Refresh the list, then enable the plugin. New plugins are disabled by default."} /></li>
				<li><UiText text={"Restart LearnHarness after changing loaded code. Preserve "} /><code><UiText text={"data/"} /></code><UiText text={" beside "} /><code><UiText text={"dist/"} /></code><UiText text={" when updating."} /></li>
			</ol>
		</details>
		<div data-testid="plugin-authoring-help" className="space-y-2 border-t border-border/60 pt-3">
			<h3 className="text-xs uppercase tracking-widest"><UiText text={"Build a plugin"} /></h3>
			<p className="font-prose text-sm text-muted-foreground"><UiText text={"Download the authoring skill for your coding agent."} /></p>
			<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring"><UiText text={"Download authoring skill"} /></a></Button>
		</div>
		<div data-testid="plugin-directory" className="border-t border-border/60 pt-3">
			<p className="text-xs text-muted-foreground"><UiText text={"Plugins directory"} /></p>
			<div className="mt-1 flex items-center gap-3">
				<code className="min-w-0 flex-1 break-all text-xs select-text">{snapshot.directory}</code>
				<Button variant="outline" size="icon-sm" aria-label={tr("Refresh plugins")} title={tr("Refresh plugins")} aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					<RefreshCw aria-hidden="true" className={snapshot.refreshing ? "animate-spin" : undefined} />
				</Button>
			</div>
		</div>
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words text-xs text-destructive"><UiText text={conflict.error} /></p>)}
		</>}
		{snapshot.error && <p role="alert" className="text-xs text-destructive"><UiText text={snapshot.error} /></p>}
		{snapshot.loading ? <p role="status" className="text-xs text-muted-foreground"><UiText text={"Loading plugins…"} /></p>
			: plugins.length === 0 ? <p className="text-xs text-muted-foreground">{core ? tr("No Core plugins available.") : tr("No community plugins installed.")}</p>
				: plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin}
					onSettings={() => onOpenSettings?.(plugin.info.id)} />)}
	</SettingsSection>;
}

function PluginRow({ plugin, onSettings }: { plugin: FrontendPlugin; onSettings: () => void }) {
	const tr = useTranslate();
	const { manager, snapshot } = usePlugins();
	const { info } = plugin;
	const name = info.manifest?.name ?? info.id;
	return <div className="border-t border-border/60 pt-3" data-testid={`plugin-${info.id}`}>
		<SettingsRow label={tr(name)} hint={[info.origin === "community" ? info.manifest?.version : undefined, tr(plugin.busy ? "Saving…" : plugin.error ? "Error" : plugin.phase === "loading" ? "Loading…" : info.enabled ? "Enabled" : "Disabled")].filter(Boolean).join(" · ")}>
			<div className="flex shrink-0 items-center gap-2">
				{info.enabled && <button type="button" aria-label={tr("Settings for {value0}", { value0: name })} title={tr("Settings for {value0}", { value0: name })}
					className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					onClick={onSettings}><Settings className="size-3.5" aria-hidden="true" /></button>}
				<Toggle label={tr("Enable {value0}", { value0: name })} checked={info.enabled} disabled={!manager || plugin.busy || snapshot.refreshing || (!info.manifest && !info.enabled)} onChange={enabled => void manager?.setEnabled(info.id, enabled)} />
			</div>
		</SettingsRow>
		{info.manifest?.description && <p className="mt-1 font-prose text-sm text-muted-foreground"><UiText text={info.manifest.description} /></p>}
		{plugin.error && <p role="alert" className="mt-2 break-words text-xs text-destructive"><UiText text={plugin.error} /></p>}
	</div>;
}
