"use client";
import { UiText, useTranslate } from "@/components/i18n";


import type { FrontendPlugin } from "@/components/plugin-manager";
import { PluginMountPoint } from "@/components/plugins";
import { PluginSettingsRows } from "@/components/plugin-ui-host";
import { SettingsSection } from "./controls";

/** Plugin persistence belongs to the registration; the host only presents it. */
export function PluginSettingsPage({ plugin }: { plugin: FrontendPlugin }) {
	const tr = useTranslate();
	const { info, settings } = plugin;
	const name = info.manifest?.name ?? info.id;
	return <SettingsSection title={tr(name)} testid={`section-plugin-${info.id}`}>
		{plugin.error && <p role="alert" className="break-words text-xs text-destructive"><UiText text={plugin.error} /></p>}
		{plugin.phase === "loading" ? <p role="status" className="text-xs text-muted-foreground"><UiText text={"Loading plugin settings…"} /></p>
			: plugin.phase === "error" ? !plugin.error && <p role="alert" className="text-xs text-destructive"><UiText text={"Plugin settings could not be loaded."} /></p>
				: !settings ? <p className="text-xs text-muted-foreground"><UiText text={"No settings available."} /></p>
					: typeof settings === "function" ? <PluginMountPoint pluginId={info.id} mount={settings} label={tr("{value0} settings", { value0: name })} />
						: <PluginSettingsRows schema={settings} />}
	</SettingsSection>;
}
