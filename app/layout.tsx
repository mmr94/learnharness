import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import { cookies, headers } from "next/headers";
import { LocaleProvider } from "@/components/i18n";
import { AccountProvider } from "@/components/account-access";
import { LOCALE_COOKIE, uiLocale } from "@/lib/i18n";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { readThemeBoot } from "@/src/server";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

export const metadata: Metadata = {
	title: "Learning Harness",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
	appleWebApp: { capable: true, title: "LearnHarness", statusBarStyle: "default" },
	icons: { apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }] },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", interactiveWidget: "resizes-content", themeColor: "#141414" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the
	// record and the theme files are per-machine disk state — without it a
	// prerendered route (settings) would bake the BUILD machine's record.
	await connection();
	const { appearance, theme, vars } = readThemeBoot();
	const locale = uiLocale((await cookies()).get(LOCALE_COOKIE)?.value);
	const requestHeaders = await headers();
	// The gateway authenticates and overwrites these headers. They only enable
	// client account controls; they are never the server's authorization gate.
	const accountEnabled = requestHeaders.get("x-lh-account-gateway") === "1";
	const accountId = requestHeaders.get("x-lh-account-id");
	let accountName = "";
	try { accountName = decodeURIComponent(requestHeaders.get("x-lh-account-name") ?? ""); } catch { /* Guard fails closed for malformed identity. */ }
	const initialAccount = accountEnabled && accountId && accountName ? { id: accountId, username: accountName } : null;
	return (
		<html
			lang={locale}
			className={`${theme.mode} ${ui.variable} ${prose.variable}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<LocaleProvider initialLocale={locale}><AccountProvider enabled={accountEnabled} initialAccount={initialAccount}><ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
			</AccountProvider>
			</LocaleProvider>
		</body>
		</html>
	);
}
