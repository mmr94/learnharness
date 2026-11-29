import type { MetadataRoute } from "next";

/** Public installation metadata only. No account, lesson, or credential data. */
export default function manifest(): MetadataRoute.Manifest {
	return {
		id: "/",
		name: "LearnHarness",
		short_name: "LearnHarness",
		description: "Leçons interactives et graphe de connaissances personnel.",
		lang: "fr",
		start_url: "/",
		scope: "/",
		display: "standalone",
		background_color: "#141414",
		theme_color: "#141414",
		categories: ["education"],
		icons: [
			{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
			{ src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
		],
	};
}
