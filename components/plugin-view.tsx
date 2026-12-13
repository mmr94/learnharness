"use client";
import { UiText, useTranslate } from "@/components/i18n";


import Link from "next/link";
import { useRef } from "react";
import { usePathname } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary } from "./plugin-surfaces";
import { PluginMountPoint, usePlugins } from "@/components/plugins";
import { SettingsIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { useSidebar } from "@/components/sidebar";
import { flashcardsLibraryPath } from "@/components/mobile-learning";
import { PluginTopBarActions } from "@/components/plugin-chrome";
import { usePluginShortcutPage } from "@/components/plugin-shortcuts";
import { Hint } from "@/components/ui/hint";
import { useSettingsDialog } from "@/components/settings/settings-context";
import { Button } from "@/components/ui/button";

export function PluginViewScreen({ pluginId, viewId }: { pluginId: string; viewId: string }) {
	const tr = useTranslate();
	const { snapshot } = usePlugins();
	const { open } = useSettingsDialog();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const viewPath = `/plugins/${encodeURIComponent(pluginId)}/${encodeURIComponent(viewId)}`;
	const { mobile } = useSidebar();
	const mobileLibrary = mobile && viewPath === flashcardsLibraryPath;
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === viewPath, viewKey: viewPath, bodyRef });
	const plugin = snapshot.plugins.find(item => item.info.id === pluginId);
	const view = plugin?.views.find(item => item.id === viewId);
	const loading = snapshot.loading || plugin?.phase === "loading";
	usePluginShortcutPage(viewPath, () => view && plugin?.info.enabled && pathname === viewPath
		? { surface: "plugin-view", pluginId, viewId } : undefined);
	const unavailable = !plugin ? "Plugin is not installed." : !plugin.info.enabled ? "This plugin is disabled." : "This plugin view is not available.";
	return <div className="flex h-full min-w-0 flex-col">
		<TopBar>
			<h1 data-plugin-chrome-title className={mobileLibrary ? "min-w-0 flex-1 font-prose text-xl font-semibold leading-tight" : "min-w-0 truncate font-title text-3xl tracking-tight"}>{tr(view?.name ?? plugin?.info.manifest?.name ?? "Plugin")}</h1>
			{!mobileLibrary && <div className="min-w-4 flex-1" aria-hidden="true" />}
			<PluginTopBarActions context={{ placement: "top-bar", surface: "plugin-view", pluginId, viewId }} />
			<Hint label={tr("Plugin settings")} side="bottom">
				<Button variant="ghost" size="icon" aria-label={tr("Plugin settings")} title={tr("Plugin settings")} className="shrink-0 max-[928px]:size-11" onClick={() => open(`plugin:${pluginId}`)}><SettingsIcon className={mobileLibrary ? "size-5" : "size-4"} /></Button>
			</Hint>
		</TopBar>
		<div ref={bodyRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
			<div data-plugin-view-scroll="" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
				{snapshot.error && <p role="alert" className="px-5 py-3 text-xs text-destructive"><UiText text={snapshot.error} /></p>}
				{plugin?.error && <p role="alert" className="px-5 py-3 text-xs text-destructive"><UiText text={plugin.error} /></p>}
				{loading ? <p role="status" className="px-5 py-4 text-xs text-muted-foreground"><UiText text={"Loading plugin…"} /></p>
					: view && plugin?.info.enabled ? <PluginMountPoint key={`${pluginId}/${viewId}/${plugin.info.revision}`} pluginId={pluginId} mount={view.mount} label={tr(view.name)} />
						: <div className="px-5 py-4 text-sm text-muted-foreground"><p><UiText text={unavailable} /></p><Link href="/" className="mt-3 inline-block underline"><UiText text={"Back to home"} /></Link></div>}
			</div>
			<SurfaceRegion target={surfaceTarget} />
		</div>
	</div>;
}
