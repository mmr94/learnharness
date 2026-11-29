"use client";

import { useEffect, useState } from "react";
import { useTranslate } from "@/components/i18n";

/** Installation remains a browser-owned action. In particular, Safari has no
 * beforeinstallprompt API, so instructions are more honest than a fake button. */
export function InstallApp() {
	const tr = useTranslate();
	const [available, setAvailable] = useState(false);
	useEffect(() => {
		if (typeof window.matchMedia !== "function" || navigator.userAgent.includes("Electron")) return;
		const standalone = window.matchMedia("(display-mode: standalone)");
		const update = () => setAvailable(!standalone.matches && !(navigator as Navigator & { standalone?: boolean }).standalone);
		update();
		standalone.addEventListener("change", update);
		window.addEventListener("appinstalled", update);
		return () => {
			standalone.removeEventListener("change", update);
			window.removeEventListener("appinstalled", update);
		};
	}, []);
	if (!available) return null;
	return <details className="border-t border-border/60 pt-3" data-testid="install-app-help">
		<summary className="min-h-11 cursor-pointer py-2 font-prose text-sm">{tr("Install LearnHarness on your phone")}</summary>
		<div className="space-y-2 pb-2 font-prose text-sm leading-relaxed text-muted-foreground">
			<p>{tr("iPhone or iPad: open this site in Safari, tap Share, then Add to Home Screen.")}</p>
			<p>{tr("Android: open this site in Chrome, open the browser menu, then choose Install app or Add to Home screen.")}</p>
			<p>{tr("Sign in again if the installed app asks. An internet connection is required; your lessons stay on the same server.")}</p>
		</div>
	</details>;
}
