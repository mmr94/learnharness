"use client";

import type { ReactNode } from "react";
import { UiText } from "./i18n";
import { cn } from "@/lib/utils";

export interface MobileDockDictation {
	mobileDictation?: ReactNode;
	dictationActive?: boolean;
}

/** Leave validation and submission with the editor that owns the answer. */
export function DockSubmitRow({
	mobileDictation, dictationActive, canSubmit, compactionRunning, leading, children,
}: MobileDockDictation & {
	canSubmit: boolean;
	compactionRunning?: boolean;
	leading?: ReactNode;
	children: ReactNode;
}) {
	// A partial transcript can make the answer valid while recording.
	// Keep Stop reachable until the microphone has actually stopped.
	const showMic = mobileDictation && (dictationActive || !canSubmit);
	return (
		<div className={cn(
			"flex items-center justify-between gap-2 p-1 max-[928px]:[&>button]:min-h-11",
			// A missing plugin adds a second action. Let both labels wrap on narrow phones.
			leading && "max-[928px]:[&>button]:shrink max-[928px]:[&>button]:whitespace-normal max-[928px]:[&>button]:px-2 max-[928px]:[&>button]:py-0",
		)}>
			<span aria-hidden className={cn("pl-1.5 text-xs text-muted-foreground", !compactionRunning && "max-[928px]:hidden")}>
				<UiText text={compactionRunning ? "compacting session…" : "↵ submits · ⇧↵ newline"} />
			</span>
			{leading}
			{showMic ? <div className="ml-auto flex size-11 shrink-0">{mobileDictation}</div> : children}
		</div>
	);
}
