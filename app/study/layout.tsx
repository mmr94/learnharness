import type { Metadata } from "next";
import type { ReactNode } from "react";

// The client-owned title follows the active locale and loaded sheet. Avoid an
// inherited streamed title replacing it after hydration.
export const metadata: Metadata = { title: null };

export default function StudyLayout({ children }: { children: ReactNode }) {
	return children;
}
