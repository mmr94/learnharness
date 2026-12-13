"use client";

import Link from "next/link";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { BookOpenIcon, CheckIcon, DumbbellIcon, EllipsisIcon, FolderPlusIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { AccountAccess } from "./account-access";
import { INTERACTION_LAYER_Z_BASE } from "./host-dialog";
import { useTranslate } from "./i18n";
import { InteractionLayerOwner } from "./interaction-layers";
import { PluginSidebarActions } from "./plugin-chrome";
import { usePopoverDismiss } from "./popover-dismiss";

type Filter = "all" | "teach" | "practice";
type Panel = "create" | "more";
type Props = {
	onNewCourse: () => void;
	onNewPractice: () => void;
	onNewFolder?: () => void;
	kindFilter: Filter;
	onFilter: (kind: Filter) => void;
	onSettings: () => void;
	onNavigate: () => void;
	pathname: string;
};

const trigger = "flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-accent aria-expanded:bg-accent";
const row = "flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-3 text-left hover:bg-accent active:bg-accent";

export function MobileCourseActions({
	onNewCourse, onNewPractice, onNewFolder, kindFilter, onFilter, onSettings, onNavigate, pathname,
}: Props) {
	const tr = useTranslate();
	const id = useId();
	const root = useRef<HTMLDivElement>(null);
	const create = useRef<HTMLButtonElement>(null);
	const more = useRef<HTMLButtonElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState<Panel | null>(null);
	const close = (restoreFocus = true) => {
		if (restoreFocus) (open === "create" ? create : more).current?.focus({ preventScroll: true });
		setOpen(null);
	};
	const layer = usePopoverDismiss(root, open !== null, reason => close(reason === "escape"), { layerRootRef: panel });
	useLayoutEffect(() => {
		if (!open || !panel.current) return;
		panel.current.scrollTop = 0;
		panel.current.focus({ preventScroll: true });
	}, [open]);
	const run = (action: () => void) => () => { close(); action(); };
	const createLabel = tr("Create");
	const moreLabel = tr("Course options");
	return <div ref={root} className="relative flex shrink-0 items-center gap-1">
		<button type="button" ref={create} className={trigger} aria-label={createLabel} data-testid="mobile-course-create"
			aria-expanded={open === "create"} aria-controls={open === "create" ? id : undefined}
			onClick={() => setOpen(open === "create" ? null : "create")}>
			<PlusIcon aria-hidden="true" className="size-6" />
		</button>
		<button type="button" ref={more} className={trigger} aria-label={moreLabel} data-testid="mobile-course-more"
			aria-expanded={open === "more"} aria-controls={open === "more" ? id : undefined}
			onClick={() => setOpen(open === "more" ? null : "more")}>
			<EllipsisIcon aria-hidden="true" className="size-6" />
		</button>
		{/* Reserve the 3.5rem trigger row and a bottom gap inside the library. */}
		{open && <div id={id} role="group" aria-label={open === "create" ? createLabel : moreLabel} ref={panel} tabIndex={-1}
			style={{ zIndex: INTERACTION_LAYER_Z_BASE + layer.order }}
			className="absolute right-0 top-full mt-1 max-h-[calc(100cqh-4rem)] w-72 max-w-[calc(100cqw-2rem)] overflow-y-auto overscroll-contain rounded-2xl border border-border bg-popover p-2 text-left font-prose text-base font-normal text-popover-foreground shadow-xl outline-none">
			<InteractionLayerOwner.Provider value={layer.id}>
				{open === "create" ? <>
					<button type="button" className={row} data-testid="new-session" onClick={run(onNewCourse)}>
						<BookOpenIcon aria-hidden="true" className="size-5 shrink-0" />{tr("New course")}
					</button>
					<button type="button" className={row} data-testid="new-session-practice" onClick={run(onNewPractice)}>
						<DumbbellIcon aria-hidden="true" className="size-5 shrink-0" />{tr("New practice")}
					</button>
					{onNewFolder && <button type="button" className={row} data-testid="sidebar-add-folder" onClick={run(onNewFolder)}>
						<FolderPlusIcon aria-hidden="true" className="size-5 shrink-0" />{tr("New folder")}
					</button>}
				</> : <>
					<div role="group" aria-label={tr("Filter sessions")} data-testid="session-kind-filter" className="mb-1 border-b border-border pb-1">
						{(["all", "teach", "practice"] as const).map(f => <button key={f} type="button" className={row}
							data-testid={`kind-filter-${f}`} aria-pressed={kindFilter === f} onClick={run(() => onFilter(f))}>
							{tr(f === "all" ? "All" : f === "teach" ? "Teaching" : "Practice")}
							{kindFilter === f && <CheckIcon aria-hidden="true" className="ml-auto size-5 shrink-0" />}
						</button>)}
					</div>
					<PluginSidebarActions mobile={{ onRun: run(onNavigate) }}>
						<Link href="/study" prefetch={false} onClick={run(onNavigate)} className={row} data-testid="study-nav-sheets"
							aria-current={pathname === "/study" || pathname.startsWith("/study/") ? "page" : undefined}>
							<BookOpenIcon aria-hidden="true" className="size-5 shrink-0" />{tr("Practical sheets")}
						</Link>
					</PluginSidebarActions>
					<div className="mt-1 border-t border-border pt-1">
						<button type="button" className={row} data-testid="settings-entry" onClick={run(onSettings)}>
							<SettingsIcon aria-hidden="true" className="size-5 shrink-0" />{tr("Settings")}
						</button>
						<AccountAccess className="w-full gap-3! px-3! text-base! text-foreground!" />
					</div>
				</>}
			</InteractionLayerOwner.Provider>
		</div>}
	</div>;
}
