"use client";

import { EllipsisIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { INTERACTION_LAYER_Z_BASE } from "./host-dialog";
import { useTranslate } from "./i18n";
import { InteractionLayerOwner } from "./interaction-layers";
import { usePopoverDismiss } from "./popover-dismiss";

/** Place in the top row of a size container bounded by the app's bottom tabs.
 * The disclosure accepts regular links, buttons and native form controls. */
export function MobileOptions({ children, testId }: { children: ReactNode; testId: string }) {
	const tr = useTranslate();
	const id = useId();
	const root = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const close = (restoreFocus: boolean) => {
		if (restoreFocus) trigger.current?.focus({ preventScroll: true });
		setOpen(false);
	};
	const layer = usePopoverDismiss(root, open, reason => close(reason === "escape"), { layerRootRef: panel });
	useLayoutEffect(() => {
		if (open) panel.current?.focus({ preventScroll: true });
	}, [open]);
	return <div ref={root} className="lh-no-drag pointer-events-auto relative shrink-0">
		<button ref={trigger} type="button" aria-label={tr("More options")} aria-expanded={open}
			aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)} data-testid={testId}
			className="flex size-11 items-center justify-center rounded-full hover:bg-accent aria-expanded:bg-accent">
			<EllipsisIcon aria-hidden="true" className="size-6" />
		</button>
		{open && <div id={id} role="group" aria-label={tr("More options")} ref={panel} tabIndex={-1}
			onClick={event => {
				const target = event.target;
				if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest("[data-keep-open]")) return;
				if (target.closest("a,button")) close(true);
			}}
			style={{ zIndex: INTERACTION_LAYER_Z_BASE + layer.order }}
			className="absolute right-0 top-full mt-1 flex max-h-[calc(100cqh-4rem)] w-72 max-w-[calc(100cqw-2rem)] flex-col gap-1 overflow-y-auto overscroll-contain rounded-2xl border border-border bg-popover p-2 text-left font-prose text-base font-normal text-popover-foreground shadow-xl outline-none [&>*]:shrink-0 [&>a]:h-auto [&>a]:justify-start [&>button]:h-auto [&>button]:justify-start">
			<InteractionLayerOwner.Provider value={layer.id}>{children}</InteractionLayerOwner.Provider>
		</div>}
	</div>;
}
