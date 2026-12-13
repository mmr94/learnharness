"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useInteractionLayers, type CloseOutcome } from "@/components/interaction-layers";
import { ChatGPTUIProvider } from "./chatgpt-connection";
import { NativeSubscriptionUIProvider } from "./subscription-connections";
import {
	createSettingsWriteOrder,
	SettingsDialogContext,
	SettingsWriteOrderContext,
	type SettingsSectionId,
} from "./settings-context";

// Keep the shell outside the dialog's section/renderer graph. SSR remains
// enabled; the existing closed-by-default modal is loaded only when opened.
const SettingsDialog = dynamic(() => import("./settings-dialog").then(module => module.SettingsDialog));

/** The single app-lifetime host retains navigation and write ordering across
 * modal open/close cycles. Sections and consumers share the leaf contexts. */
export function SettingsDialogProvider({ children, mobile = false }: { children: ReactNode; mobile?: boolean }) {
	const interactions = useInteractionLayers();
	const layerId = useId();
	const writeOrder = useRef(createSettingsWriteOrder());
	const [show, setShow] = useState(false);
	// An untargeted open goes to the mobile index. Explicit provider links
	// must still go straight to Keys, even when no individual row is given.
	const [landOn, setLandOn] = useState<SettingsSectionId>();
	const [landOnRow, setLandOnRow] = useState<string | null>(null);
	const [navigationRequest, setNavigationRequest] = useState(0);
	const open = useCallback((section?: string, row?: string) => {
		if (interactions.getLayer(layerId) && interactions.popTo(layerId) !== "closed") return;
		interactions.invalidateOpening();
		setNavigationRequest(request => request + 1);
		setLandOn(section ? section as SettingsSectionId : undefined);
		setLandOnRow(row ?? null);
		setShow(true);
	}, [interactions, layerId]);
	const close = useCallback((): CloseOutcome => { setShow(false); return "closed"; }, []);
	useEffect(() => window.lh?.onOpenSettings?.((section) => open(section)), [open]);
	useEffect(() => {
		const onPluginSettings = (event: Event) => {
			const pluginId: unknown = (event as CustomEvent<unknown>).detail;
			if (typeof pluginId === "string") open(`plugin:${pluginId}`);
		};
		window.addEventListener("lh:open-plugin-settings", onPluginSettings);
		return () => window.removeEventListener("lh:open-plugin-settings", onPluginSettings);
	}, [open]);
	return <ChatGPTUIProvider><NativeSubscriptionUIProvider><SettingsWriteOrderContext.Provider value={writeOrder}><SettingsDialogContext.Provider value={{ open }}>
		{children}
		{show && <SettingsDialog mobile={mobile} onClose={close} initialSection={landOn} initialRow={landOnRow} navigationRequest={navigationRequest} layerId={layerId} />}
	</SettingsDialogContext.Provider></SettingsWriteOrderContext.Provider></NativeSubscriptionUIProvider></ChatGPTUIProvider>;
}
