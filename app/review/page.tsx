import { cookies } from "next/headers";
import { LOCALE_COOKIE, translateUi, uiLocale } from "@/lib/i18n";
import { ReviewWorkspace } from "@/components/review/review-workspace";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
	const locale = uiLocale((await cookies()).get(LOCALE_COOKIE)?.value);
	return { title: `${translateUi("Quick review", locale)} — LearnHarness` };
}

export default async function ReviewPage({ searchParams }: {
	searchParams: Promise<{ session?: string | string[]; sheetId?: string | string[]; minutes?: string | string[] }>;
}) {
	const query = await searchParams;
	const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
	return <ReviewWorkspace initialSessionId={first(query.session)} sheetId={first(query.sheetId)}
		quickStart={query.minutes === "3" && query.session === undefined && query.sheetId === undefined} />;
}
