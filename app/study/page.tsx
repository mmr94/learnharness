import { StudyLibraryScreen } from "@/components/study/study-library";
import { parseStudyLibraryQuery } from "@/components/study/library-query";

export default async function StudyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	return <StudyLibraryScreen initialQuery={parseStudyLibraryQuery(await searchParams)} />;
}
