"use client";

import { createContext, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { EllipsisIcon } from "lucide-react";
import { INTERACTION_LAYER_Z_BASE } from "./host-dialog";
import { useTranslate } from "./i18n";
import { InteractionLayerOwner } from "./interaction-layers";
import { usePopoverDismiss } from "./popover-dismiss";

export const MobileChatMenuContext = createContext<{
	open: boolean;
	show: () => void;
	trigger: RefObject<HTMLButtonElement | null>;
} | null>(null);

/** Keep the session's single model binding alive even while its controls are
 * hidden. The same disclosure also works on a new chat without plugin actions. */
export function MobileChatMenu({ mobileControls, children }: { mobileControls: ReactNode; children?: (close: () => void) => ReactNode }) {
	const tr = useTranslate();
	const id = useId();
	const root = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const layer = usePopoverDismiss(root, open, reason => {
		setOpen(false);
		if (reason === "escape") trigger.current?.focus({ preventScroll: true });
	}, { layerRootRef: panel });
	useLayoutEffect(() => {
		const element = panel.current;
		if (!element || !open) return;
		element.scrollTop = 0;
		element.focus({ preventScroll: true });
	}, [open]);

	return <div ref={root} className="lh-no-drag pointer-events-auto relative shrink-0">
		<button type="button" ref={trigger} aria-label={tr("Session options")} aria-expanded={open} aria-controls={id}
			data-testid="mobile-chat-menu" onClick={() => setOpen(value => !value)}
			className="flex size-11 items-center justify-center rounded-full text-foreground hover:bg-accent aria-expanded:bg-accent">
			<EllipsisIcon aria-hidden="true" className="size-5" />
		</button>
		<div hidden={!open} id={id} role="group" aria-label={tr("Session options")} ref={panel} tabIndex={-1}
			data-testid="plugin-top-bar-menu" style={{ zIndex: INTERACTION_LAYER_Z_BASE + layer.order }}
			className="absolute right-0 top-full mt-2 max-h-[calc(var(--lh-mobile-height,100dvh)-5rem-env(safe-area-inset-top)-var(--lh-safe-bottom))] w-80 max-w-[calc(100vw-1.5rem-env(safe-area-inset-left)-env(safe-area-inset-right))] overflow-y-auto overscroll-contain rounded-2xl border bg-popover p-2 font-ui text-popover-foreground shadow-xl outline-none">
			<InteractionLayerOwner.Provider value={open ? layer.id : null}>
				<MobileChatMenuContext.Provider value={{ open, show: () => setOpen(true), trigger }}>
					{mobileControls}
				</MobileChatMenuContext.Provider>
			</InteractionLayerOwner.Provider>
			{open && children && <div role="menu" aria-label={tr("More plugin actions")} className="mt-1 border-t pt-1">
				{children(() => setOpen(false))}
			</div>}
		</div>
	</div>;
}
