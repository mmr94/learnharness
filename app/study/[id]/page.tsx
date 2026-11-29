import { StudyDetail } from "@/components/study/study-detail";

export default async function PracticalSheetPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const [{ id }, query] = await Promise.all([params, searchParams]);
	return <StudyDetail key={id} sheetId={id} returnTo={typeof query.returnTo === "string" ? query.returnTo : undefined} />;
}
