"use client";

import { useEffect, useId, useState, type ComponentProps } from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { useTranslate } from "@/components/i18n";
import { cn } from "@/lib/utils";
import { Input } from "./input";

type SecretInputProps = Omit<ComponentProps<typeof Input>, "type"> & { containerClassName?: string };

/** The caller continues to own the value, ref, validation and submission.
 * Changing visibility only changes the native input's presentation. */
export function SecretInput({ id, className, containerClassName, disabled, ...props }: SecretInputProps) {
	const tr = useTranslate();
	const generatedId = useId();
	const inputId = id ?? generatedId;
	const [visible, setVisible] = useState(false);
	const revealed = visible && !disabled;
	const label = tr(revealed ? "Hide API key" : "Show API key");
	useEffect(() => { if (disabled) setVisible(false); }, [disabled]);
	return <span className={cn("relative min-w-0 flex-1", containerClassName)}>
		<Input autoComplete="off" autoCorrect="off" spellCheck={false} {...props}
			id={inputId} disabled={disabled} type={revealed ? "text" : "password"}
			className={cn(className, "pr-10")} />
		<button type="button" aria-label={label} title={label} aria-controls={inputId}
			aria-pressed={revealed} disabled={disabled}
			onMouseDown={event => event.preventDefault()}
			onKeyDown={event => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
			onClick={() => setVisible(value => !value)}
			className="absolute inset-y-0 right-0 inline-flex w-9 items-center justify-center rounded-r-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40">
			{revealed ? <EyeOffIcon aria-hidden="true" className="size-4" /> : <EyeIcon aria-hidden="true" className="size-4" />}
		</button>
	</span>;
}
