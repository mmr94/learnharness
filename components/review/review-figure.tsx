"use client";

import { useId, useRef, useState } from "react";
import { MaximizeIcon, XIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { useTranslate } from "@/components/i18n";
import { Button } from "@/components/ui/button";
import type { ReviewDiagram } from "@/src/core";

function Diagram({ diagram, id }: { diagram: ReviewDiagram; id?: string }) {
	return (
		<svg id={id} role="img" aria-label={diagram.alt} viewBox={`0 0 320 ${diagram.height}`}
			className="block h-auto w-full" focusable="false">
			<g stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
				{diagram.lines.map(([x1, y1, x2, y2], index) =>
					<line key={index} x1={x1} y1={y1} x2={x2} y2={y2} />)}
			</g>
			<g fill="currentColor" fontFamily="system-ui, sans-serif" fontSize={13} fontWeight={500}
				textAnchor="middle" dominantBaseline="middle">
				{diagram.labels.map(([x, y, label], index) =>
					<text key={index} x={x} y={y}>{label}</text>)}
			</g>
		</svg>
	);
}

export function ReviewFigure({ diagram }: { diagram: ReviewDiagram }) {
	const tr = useTranslate();
	const description = useId();
	const closeButton = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const [zoomed, setZoomed] = useState(false);
	const close = () => setOpen(false);

	return <>
		<button type="button" data-testid="review-figure" aria-haspopup="dialog"
			aria-label={tr("Expand diagram")} aria-describedby={description}
			onClick={event => {
				// Safari doesn't focus tapped buttons. Give HostDialog its return target.
				event.currentTarget.focus({ preventScroll: true });
				setZoomed(false);
				setOpen(true);
			}}
			className="group flex w-full cursor-zoom-in items-start rounded-xl border border-border bg-card pl-2 text-card-foreground hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
			<span className="mx-auto min-w-0 max-w-[320px] flex-1 py-2">
				<Diagram id={description} diagram={diagram} />
			</span>
			<span className="grid size-11 shrink-0 place-items-center text-muted-foreground group-hover:text-foreground">
				<MaximizeIcon aria-hidden="true" className="size-4" />
			</span>
		</button>
		<HostDialog open={open} onClose={close} initialFocusRef={closeButton} aria-label="Figure"
			backdropProps={{
				className: "fixed inset-0 flex items-center justify-center bg-background/80 backdrop-blur-sm",
				style: {
					padding: "max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left))",
				},
			}}
			frame={<div className="flex max-h-full w-full min-w-0 max-w-3xl flex-col rounded-xl border border-border bg-card p-1 text-card-foreground shadow-xl" />}>
			<div className="flex shrink-0 justify-end gap-1">
				<Button type="button" variant="ghost" size="icon" className="size-11"
					aria-label={zoomed ? tr("Zoom out") : tr("Zoom in")} onClick={() => setZoomed(value => !value)}>
					{zoomed ? <ZoomOutIcon aria-hidden="true" /> : <ZoomInIcon aria-hidden="true" />}
				</Button>
				<Button ref={closeButton} type="button" variant="ghost" size="icon" className="size-11"
					aria-label={tr("Close")} onClick={close}>
					<XIcon aria-hidden="true" />
				</Button>
			</div>
			<div tabIndex={0} role="region" aria-label={tr("Figure")}
				className="min-h-0 overflow-auto overscroll-contain rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
				<div className={zoomed ? "w-[200%]" : "w-full"}>
					<Diagram diagram={diagram} />
				</div>
			</div>
		</HostDialog>
	</>;
}
