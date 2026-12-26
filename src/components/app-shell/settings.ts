"use client";

import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { views, type PlanView } from "./plan-view";
import type { PanelState } from "./use-panel";

// Keep the existing key so upgrading the shell preserves device preferences.
export const STORAGE_KEY = "caishen.prototype.app-shell.v2";

export const SIDEBAR = { defaultWidth: 320, min: 200, max: 360 };
export const INSPECTOR = { defaultWidth: 520, min: 288, max: 520 };

export type Theme = "dark" | "light";
export type Settings = {
  sidebar: PanelState;
  inspector: PanelState;
  theme: Theme;
  // A Monkeytype palette name, applied over the dark theme; null keeps the
  // shell's own colors.
  palette: string | null;
  // The plan's focused view; like YNAB, remembered on this device.
  planView: PlanView | null;
  sidebarSectionOrder: string[];
};

export const defaults: Settings = {
  sidebar: { width: SIDEBAR.defaultWidth, collapsed: false },
  inspector: { width: INSPECTOR.defaultWidth, collapsed: false },
  theme: "dark",
  palette: null,
  planView: null,
  sidebarSectionOrder: ["cash", "credit", "tracking", "people", "loans"],
};

const panel = z.object({
  width: z.number().finite().positive(),
  collapsed: z.boolean(),
});
const storedSettings = z.object({
  sidebar: panel.catch(defaults.sidebar),
  inspector: panel.catch(defaults.inspector),
  theme: z.enum(["dark", "light"]).catch(defaults.theme),
  palette: z.string().nullable().catch(null),
  planView: z
    .string()
    .transform((id) => views.find((view) => view.id === id)?.id ?? null)
    .catch(null),
  sidebarSectionOrder: z.array(z.string()).optional().catch(undefined),
  peopleBefore: z.string().nullable().optional().catch(undefined),
});

function parse(saved: string | null): Settings {
  if (!saved) return defaults;
  let value: unknown;
  try {
    value = JSON.parse(saved);
  } catch (error) {
    if (error instanceof SyntaxError) return defaults;
    throw error;
  }
  const parsed = storedSettings.safeParse(value);
  if (!parsed.success) return defaults;
  const { peopleBefore, ...stored } = parsed.data;
  const settings = {
    ...stored,
    sidebarSectionOrder:
      stored.sidebarSectionOrder ?? defaults.sidebarSectionOrder,
  };
  if (!stored.sidebarSectionOrder && peopleBefore !== undefined) {
    const order = defaults.sidebarSectionOrder.filter((id) => id !== "people");
    const before = order.indexOf(peopleBefore ?? "");
    order.splice(before < 0 ? order.length : before, 0, "people");
    settings.sidebarSectionOrder = order;
  }
  return settings;
}

function savedSettings() {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    if (error instanceof DOMException && error.name === "SecurityError")
      return null;
    throw error;
  }
}

// The settings saved on this device, read once.
export function readSettings() {
  if (typeof window === "undefined") return defaults;
  return parse(savedSettings());
}

const subscribe = (onChange: () => void) => {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
};

// The saved settings for a server-rendered screen: the defaults on the
// server, then this device's settings from the first client render.
export function useSavedSettings() {
  const saved = useSyncExternalStore(subscribe, savedSettings, () => null);
  return useMemo(() => parse(saved), [saved]);
}
