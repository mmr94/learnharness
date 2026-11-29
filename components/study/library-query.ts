/** Client-safe route data. Server pages must not invoke an export from a
 * 'use client' module to parse the incoming URL. */
export interface StudyLibraryQuery { search: string; chatId: string; archived: boolean; offset: number; tab: "sheets" | "checkpoints" }

export function parseStudyLibraryQuery(values: Record<string, string | string[] | undefined>): StudyLibraryQuery {
	const value = (name: string) => { const entry = values[name]; return typeof entry === "string" ? entry : entry?.[0] ?? ""; };
	const rawOffset = Number(value("offset"));
	return { search: value("search").slice(0, 300), chatId: value("chatId").slice(0, 200), archived: value("archived") === "true", offset: Number.isSafeInteger(rawOffset) && rawOffset > 0 ? Math.min(rawOffset, 1_000_000) : 0, tab: value("tab") === "checkpoints" ? "checkpoints" : "sheets" };
}
