"use client";

import { createContext, useContext, type RefObject } from "react";
import type { UserSettings } from "@/src/core";

export type SettingsSectionId = "keys" | "agent" | "appearance" | "graph" | "keyboard" | "general" | "plugins" | "core-plugins" | `plugin:${string}`;

/** The persistent host owns both contexts. This leaf must not import the
 * dialog, sections, sidebar or consumers: they all depend on its identity.
 * `open(section?, row?)` keeps the existing Keys deep-link contract: row is
 * the env-var key (for example DEEPGRAM_API_KEY), not a test ID. */
export const SettingsDialogContext = createContext<{ open: (section?: string, row?: string) => void }>({ open: () => {} });

export interface SettingsWriteOrder {
	issued: number;
	acknowledged: number;
	disclosureSave?: Promise<void>;
	record?: UserSettings;
	fileAccessError?: string | null;
	pendingWrites: number;
	promptDeletion?: Promise<void>;
	listeners: Set<(record: UserSettings, fileAccessError: string | null) => void>;
}

export function createSettingsWriteOrder(): SettingsWriteOrder {
	return { issued: 0, acknowledged: 0, pendingWrites: 0, listeners: new Set() };
}

export const SettingsWriteOrderContext = createContext<RefObject<SettingsWriteOrder> | null>(null);

export function useSettingsDialog() {
	return useContext(SettingsDialogContext);
}
