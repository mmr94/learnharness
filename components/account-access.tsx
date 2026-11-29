"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { UserRound } from "lucide-react";
import { useTranslate } from "@/components/i18n";

export interface AccountIdentity { id: string; username: string }
export type AccountVerificationState = "ready" | "checking" | "unavailable" | "changed";

interface AccountVerifierOptions {
	accountId: string;
	fetchAccount: (signal: AbortSignal) => Promise<Response>;
	onState: (state: AccountVerificationState) => void;
	onChanged: () => void;
	timeoutMs?: number;
}

/** Each application tree retains the account that created it. A late response
 * cannot authorize another tree or revive an already-invalidated session. */
export function createAccountVerifier(options: AccountVerifierOptions) {
	let disposed = false;
	let changed = false;
	let generation = 0;
	let active: { controller: AbortController; promise: Promise<void> } | undefined;
	const markChanged = () => {
		if (disposed || changed) return;
		changed = true;
		generation++;
		active?.controller.abort();
		active = undefined;
		options.onState("changed");
		options.onChanged();
	};
	return {
		verify(): Promise<void> {
			if (disposed || changed) return Promise.resolve();
			if (active) return active.promise;
			const controller = new AbortController();
			const current = ++generation;
			options.onState("checking");
			const promise = Promise.resolve().then(async () => {
				let timer: ReturnType<typeof setTimeout> | undefined;
				try {
					const operation = (async () => {
						const response = await options.fetchAccount(controller.signal);
						if (response.status === 401) return { status: response.status, account: null };
						if (!response.ok) throw new Error("Account verification unavailable");
						return { status: response.status, account: await response.json() as unknown };
					})();
					const deadline = new Promise<never>((_resolve, reject) => {
						timer = setTimeout(() => { controller.abort(); reject(new Error("Account verification timeout")); }, options.timeoutMs ?? 15_000);
					});
					const { status, account } = await Promise.race([operation, deadline]);
					if (disposed || changed || current !== generation || controller.signal.aborted) return;
					if (status === 401) { markChanged(); return; }
					if (!account || typeof account !== "object" || typeof (account as { id?: unknown }).id !== "string") {
						throw new Error("Invalid account verification response");
					}
					if ((account as { id: string }).id !== options.accountId) { markChanged(); return; }
					options.onState("ready");
				} catch {
					if (!disposed && !changed && current === generation) options.onState("unavailable");
				} finally {
					clearTimeout(timer);
					if (current === generation) active = undefined;
				}
			});
			active = { controller, promise };
			return promise;
		},
		markChanged,
		invalidate() {
			if (disposed || changed) return;
			generation++;
			active?.controller.abort();
			active = undefined;
		},
		dispose() {
			disposed = true;
			generation++;
			active?.controller.abort();
			active = undefined;
		},
	};
}

/** App-owned drafts/preferences only. Provider secrets are never kept here. */
export function clearAccountClientState(storages: readonly Pick<Storage, "length" | "key" | "removeItem">[]): void {
	for (const storage of storages) {
		try {
			for (let index = storage.length - 1; index >= 0; index--) {
				const key = storage.key(index);
				if (key && (key.startsWith("lh:") || key.startsWith("lh."))) storage.removeItem(key);
			}
		} catch { /* A denied browser store must not prevent session revocation. */ }
	}
}

export function accountLoginPath(path: string): string {
	const next = path.startsWith("/") && !path.startsWith("//") && !/[\\\u0000-\u001f\u007f]/.test(path) ? path : "/";
	return `/auth/login?next=${encodeURIComponent(next)}`;
}

interface AccountGuardRuntime {
	fetch?: typeof fetch;
	redirect?: (path: string) => void;
	clearStorage?: () => void;
	currentPath?: () => string;
}

const AccountContext = createContext<AccountIdentity | null>(null);
export function useAccount() { return useContext(AccountContext); }

export function AccountProvider({ enabled = false, initialAccount, children, runtime }: {
	enabled?: boolean;
	initialAccount?: AccountIdentity | null;
	children: ReactNode;
	/** Injected only by client tests; Server Component callers pass data props. */
	runtime?: AccountGuardRuntime;
}) {
	const tr = useTranslate();
	const seed = useRef(initialAccount?.id ?? null);
	const content = useRef<HTMLDivElement>(null);
	const rememberedFocus = useRef<HTMLElement | null>(null);
	const verifier = useRef<ReturnType<typeof createAccountVerifier> | null>(null);
	const [state, setState] = useState<AccountVerificationState>("ready");
	const identityMismatch = enabled && (!seed.current || seed.current !== initialAccount?.id);
	const identity = useMemo(() => enabled && !identityMismatch ? initialAccount ?? null : null, [enabled, identityMismatch, initialAccount]);

	useEffect(() => {
		if (!enabled) return;
		const clearAndRedirect = () => {
			if (runtime?.clearStorage) runtime.clearStorage();
			else {
				// Accessors themselves can throw in a restricted browser context.
				for (const name of ["localStorage", "sessionStorage"] as const) {
					try { clearAccountClientState([window[name]]); } catch { /* Continue to login. */ }
				}
			}
			const destination = accountLoginPath(runtime?.currentPath?.() ?? `${window.location.pathname}${window.location.search}`);
			if (runtime?.redirect) runtime.redirect(destination);
			else window.location.replace(destination);
		};
		if (identityMismatch || !seed.current) { clearAndRedirect(); return; }

		const hideContent = () => {
			const root = content.current;
			if (!root) return;
			const focused = document.activeElement;
			if (focused instanceof HTMLElement && root.contains(focused)) rememberedFocus.current = focused;
			// Synchronous masking is intentional for a restored BFCache page:
			// wait for canonical identity before the cached lesson can be used.
			root.setAttribute("data-account-checking", "true");
			root.inert = true;
			document.documentElement.setAttribute("data-lh-account-checking", "true");
		};
		const current = createAccountVerifier({
			accountId: seed.current,
			fetchAccount: signal => (runtime?.fetch ?? fetch)("/api/account", { signal, credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } }),
			onState(next) {
				if (next === "ready") {
					document.documentElement.removeAttribute("data-lh-account-checking");
					content.current?.setAttribute("data-account-checking", "false");
					if (content.current) content.current.inert = false;
					const previous = rememberedFocus.current;
					if (previous?.isConnected && content.current?.contains(previous)) previous.focus({ preventScroll: true });
					rememberedFocus.current = null;
				} else hideContent();
				setState(next);
			},
			onChanged: clearAndRedirect,
		});
		verifier.current = current;
		const check = () => { hideContent(); void current.verify(); };
		const onFocus = () => { if (document.visibilityState !== "hidden") check(); };
		const onVisible = () => { if (document.visibilityState === "visible") check(); };
		const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) check(); };
		const onSessionSignal = () => {
			hideContent();
			current.invalidate();
			void current.verify();
		};
		const onStorage = (event: StorageEvent) => {
			if (event.key === null || event.key === "lh:account-session-event") onSessionSignal();
		};
		const onBroadcast = (event: MessageEvent<unknown>) => {
			if (event.data && typeof event.data === "object" && (event.data as { type?: unknown }).type === "session-changed") onSessionSignal();
		};
		const channel = typeof window.BroadcastChannel === "function" ? new window.BroadcastChannel("lh-account-session") : null;
		channel?.addEventListener("message", onBroadcast);
		window.addEventListener("pageshow", onPageShow);
		window.addEventListener("focus", onFocus);
		window.addEventListener("storage", onStorage);
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			current.dispose();
			if (verifier.current === current) verifier.current = null;
			window.removeEventListener("pageshow", onPageShow);
			window.removeEventListener("focus", onFocus);
			window.removeEventListener("storage", onStorage);
			document.removeEventListener("visibilitychange", onVisible);
			channel?.removeEventListener("message", onBroadcast);
			channel?.close();
			document.documentElement.removeAttribute("data-lh-account-checking");
		};
	}, [enabled, identityMismatch, runtime]);

	if (!enabled) return children;
	const blocked = identityMismatch || state !== "ready";
	return <AccountContext.Provider value={identity}>
		<style>{".lh-account-content[data-account-checking='true']{visibility:hidden;pointer-events:none}html[data-lh-account-checking='true'] body *{visibility:hidden!important}html[data-lh-account-checking='true'] [data-lh-account-veil],html[data-lh-account-checking='true'] [data-lh-account-veil] *{visibility:visible!important}"}</style>
		<div ref={content} className="lh-account-content" data-account-checking={blocked ? "true" : "false"} inert={blocked} aria-hidden={blocked || undefined}>
			{identityMismatch ? null : children}
		</div>
		{blocked && <div data-lh-account-veil="" className="fixed inset-0 z-[10000] flex items-center justify-center bg-background px-6 text-foreground" role={state === "unavailable" || identityMismatch || state === "changed" ? "alert" : "status"}>
			<div className="max-w-sm space-y-4 font-prose text-base leading-relaxed">
				<p>{tr(identityMismatch || state === "changed" ? "Your session has changed. Sign in again." : state === "unavailable" ? "Could not verify your session. Retry." : "Checking your session…")}</p>
				{state === "unavailable" && <button type="button" className="min-h-11 rounded-md border border-border bg-card px-4 py-2 hover:bg-accent" onClick={() => void verifier.current?.verify()}>{tr("Retry")}</button>}
				{(identityMismatch || state === "changed") && <a className="inline-flex min-h-11 items-center underline underline-offset-4" href="/auth/login">{tr("Sign in again")}</a>}
			</div>
		</div>}
	</AccountContext.Provider>;
}

/** The account name is user data and deliberately stays untranslated. */
export function AccountAccess({ className = "" }: { className?: string }) {
	const account = useAccount();
	const tr = useTranslate();
	if (!account) return null;
	return <a href="/auth/account" title={tr("Account")} aria-label={tr("Account: {username}", { username: account.username })}
		className={`inline-flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground ${className}`}>
		<UserRound className="size-4 shrink-0" aria-hidden="true" /><span className="truncate">{account.username}</span>
	</a>;
}
