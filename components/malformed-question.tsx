"use client";
import { UiText, useTranslate } from "@/components/i18n";


import { Button } from "@/components/ui/button";

/** Recovery belongs to the transcript, never the answer dock. The caller
 * only offers it for the current saved malformed batch, not failed/aborted
 * generations or historical attempts. */
export function MalformedQuestion({ onRetry, disabled, reason }: {
	onRetry?: () => void;
	disabled?: boolean;
	reason?: string;
}) {
	const tr = useTranslate();
	return (
		<div data-testid="malformed-question" className="my-2 rounded-xl border border-dashed bg-card/60 p-3 text-sm text-muted-foreground">
			<p><UiText text={"This question could not be displayed."} />{onRetry ? tr(" Retry it or send a message to continue.") : ""}</p>
			{onRetry && <Button type="button" variant="outline" size="xs" className="mt-2" disabled={disabled}
				title={tr(reason ?? "Requests a replacement from the model.")} data-testid="retry-malformed-question" onClick={onRetry}><UiText text={"Retry question"} /></Button>}
			{reason && <p className="mt-1 text-xs"><UiText text={reason} /></p>}
		</div>
	);
}
