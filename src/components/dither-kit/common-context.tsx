"use client";

import {
  Children,
  createContext,
  isValidElement,
  type ReactNode,
  use,
} from "react";
import type { Seed } from "./palette";

/** A single tooltip row — one series (bar) or one slice (pie). */
export type TooltipItem = {
  name: string;
  label: string;
  value: number;
  seed: Seed;
  dimmed: boolean;
};

// Interface-typed rows lack an implicit index signature. Only the controllers
// need to index them by the configured field names.
export type ChartRow = object;

export function partitionChartChildren(children: ReactNode) {
  const backChildren: ReactNode[] = [];
  const svgChildren: ReactNode[] = [];
  const domChildren: ReactNode[] = [];
  Children.forEach(children, (child) => {
    // A composed chart part can declare its layer as a static property.
    const layer =
      isValidElement(child) && typeof child.type !== "string"
        ? (child.type as { chartLayer?: "back" | "dom" }).chartLayer
        : undefined;
    if (layer === "back") backChildren.push(child);
    else if (layer === "dom") domChildren.push(child);
    else svgChildren.push(child);
  });
  return { backChildren, svgChildren, domChildren };
}

export type CommonChart = {
  names: string[];
  selectedDataKey: string | null;
  selectDataKey: (key: string | null) => void;
  setFocusDataKey: (key: string | null) => void;
  hoverIndex: number | null;
  heading: (index: number, labelKey?: string) => string | null;
  itemsAt: (index: number) => TooltipItem[];
  ready: boolean;
  tooltipLeft: number; // clamped px for the floating tooltip
  tooltipTop: number; // px — follows the hovered node (cartesian) / cursor (polar)
};

export const CommonChartContext = createContext<CommonChart | null>(null);

export function useCommonChart() {
  const ctx = use(CommonChartContext);
  if (!ctx) {
    throw new Error(
      "Chart parts must be used within <BarChart /> or <PieChart />.",
    );
  }
  return ctx;
}
