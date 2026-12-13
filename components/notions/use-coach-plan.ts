"use client";

import { useCallback, useEffect, useState } from "react";
import { useNotifyHub } from "@/components/server-events";
import { getCoachPlan } from "@/lib/coach-client";
import type { CoachPlan } from "@/src/core";

/** The plan is optional. Its failure must never block the native review or lesson. */
export function useCoachPlan() {
	const hub = useNotifyHub();
	const [plan, setPlan] = useState<CoachPlan>();
	const [failed, setFailed] = useState(false);
	const [revision, setRevision] = useState(0);
	const refresh = useCallback(() => setRevision(n => n + 1), []);
	useEffect(() => {
		const off = hub?.subscribe("study-changed", refresh);
		const offChats = hub?.subscribe("chats-changed", refresh);
		const offSync = hub?.onResync(refresh);
		const onVisible = () => { if (!document.hidden) refresh(); };
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			off?.(); offChats?.(); offSync?.();
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [hub, refresh]);
	useEffect(() => {
		const controller = new AbortController();
		void getCoachPlan(controller.signal).then(result => {
			if (controller.signal.aborted) return;
			setPlan(result);
			setFailed(false);
		}, () => {
			if (controller.signal.aborted) return;
			setPlan(undefined);
			setFailed(true);
		});
		return () => controller.abort();
	}, [revision]);
	return { plan, failed, refresh };
}
