"use client";

import type { ScaleLinear } from "d3-scale";
import { createContext, use, useCallback, useMemo, useState } from "react";
import type { CommonChart } from "./common-context";
import type { BloomInput } from "./dither-paint";
import type { DitherColor, Seed } from "./palette";
import { seedOfColor } from "./palette";
import {
  buildBandScale,
  buildYScale,
  computeBands,
  indexAtBand,
  type StackType,
} from "./scales";
import { type Dimensions, useChartPlot } from "./use-chart-dimensions";

export type ChartConfig = Record<
  string,
  { label?: string; color: DitherColor }
>;

export type Margins = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

type Row = Record<string, unknown>;

export type AreaVariant = "gradient" | "dotted" | "hatched" | "solid";
export type SeriesSpec = {
  dataKey: string;
  variant: AreaVariant;
};

export type ChartContextValue = {
  config: ChartConfig;
  configKeys: string[]; // series order for stacking
  data: Row[];
  dataLength: number;
  stackType: StackType;

  margins: Margins;
  plot: { width: number; height: number }; // inner drawing area
  ready: boolean; // true once measured (width > 0)

  xCenter: (index: number) => number; // category centre px within the plot
  indexAtX: (px: number) => number; // nearest category for a pointer x
  // Bar geometry in plot px — one source of truth for the canvas + click rects.
  barSlot: (
    index: number,
    seriesIndex: number,
    seriesCount: number,
  ) => { x: number; width: number };
  y: ScaleLinear<number, number>; // value → px within the plot
  bands: Record<string, [number, number][]>; // per-series [y0, y1] per row

  // Interaction state, shared by every part.
  selectedDataKey: string | null;
  selectDataKey: (key: string | null) => void;
  /** Focus spotlight — dims every series but this one while set. */
  focusDataKey: string | null;
  hoverIndex: number | null;
  setHoverIndex: (index: number | null) => void;
  setCursorX: (px: number) => void;
  isMouseInChart: boolean;
  setMouseInChart: (over: boolean) => void;
  hovered: boolean; // parent-driven hover (e.g. the whole card) — lifts the fill
  bloom: BloomInput; // glow on the dither canvas
  bloomOnHover: boolean; // only bloom while hovered

  // Series register themselves so the canvas knows what (and how) to paint.
  seriesSpecs: Record<string, SeriesSpec>;
  registerSeries: (spec: SeriesSpec) => void;
  unregisterSeries: (dataKey: string) => void;

  // Entrance animation (prop-driven). `revision` bumps when the data changes or
  // the replay token advances, so the canvas can re-play its entrance.
  animate: boolean;
  animationDuration: number;
  revision: number;

  // Helpers.
  seedOf: (key: string) => Seed;
  common: CommonChart;
};

const ChartContext = createContext<ChartContextValue | null>(null);

export function useChartPart(part: string, kind?: "bar") {
  const ctx = use(ChartContext);
  if (!ctx) {
    const where = kind ? "<BarChart />" : "a chart root";
    throw new Error(`<${part} /> must be used within ${where}.`);
  }
  return ctx;
}

export { ChartContext };

/** A counter that advances whenever `data` changes identity or `token` advances
 * — drives entrance replays without remounting. Uses the adjust-state-during-
 * render pattern (https://react.dev/reference/react/useState) instead of a ref:
 * the revision is derived purely from render inputs, so it stays consistent
 * across the memoized values below rather than lagging a render behind. */
export function useRevision(data: unknown, token: number) {
  const [prev, setPrev] = useState({ data, token, revision: 0 });
  if (prev.data !== data || prev.token !== token) {
    const next = { data, token, revision: prev.revision + 1 };
    setPrev(next);
    return next.revision;
  }
  return prev.revision;
}

/**
 * Builds the shared context value: resolves the plot rect from the measured
 * size minus margins, computes the x/y scales and the per-series stack bands,
 * and owns the selection + hover state every part reads.
 */
export function useChartController({
  data,
  config,
  stackType,
  dimensions,
  margins,
  animate = true,
  animationDuration = 900,
  replayToken = 0,
  hovered = false,
  bloom = "off",
  bloomOnHover = false,
  defaultSelectedDataKey = null,
  onSelectionChange,
}: {
  data: Row[];
  config: ChartConfig;
  stackType: StackType;
  dimensions: Dimensions;
  margins: Margins;
  animate?: boolean;
  animationDuration?: number;
  replayToken?: number;
  hovered?: boolean;
  bloom?: BloomInput;
  bloomOnHover?: boolean;
  defaultSelectedDataKey?: string | null;
  onSelectionChange?: (key: string | null) => void;
}): ChartContextValue {
  const configKeys = useMemo(() => Object.keys(config), [config]);
  const revision = useRevision(data, replayToken);

  const [selectedDataKey, setSelectedDataKey] = useState<string | null>(
    defaultSelectedDataKey,
  );
  const [focusDataKey, setFocusDataKey] = useState<string | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [cursorX, setCursorX] = useState(0);
  const [isMouseInChart, setMouseInChart] = useState(false);
  const [seriesSpecs, setSeriesSpecs] = useState<Record<string, SeriesSpec>>(
    {},
  );

  // Bar registers in an effect. Unstable callbacks would cause a registration loop.
  const registerSeries = useCallback((spec: SeriesSpec) => {
    setSeriesSpecs((prev) => {
      const cur = prev[spec.dataKey];
      return cur?.variant === spec.variant
        ? prev
        : { ...prev, [spec.dataKey]: spec };
    });
  }, []);
  const unregisterSeries = useCallback((dataKey: string) => {
    setSeriesSpecs((prev) => {
      if (!(dataKey in prev)) return prev;
      const next = { ...prev };
      delete next[dataKey];
      return next;
    });
  }, []);

  const selectDataKey = useCallback(
    (key: string | null) => {
      setSelectedDataKey(key);
      onSelectionChange?.(key);
    },
    [onSelectionChange],
  );

  const { stableMargins, plotWidth, plotHeight, ready } = useChartPlot(
    dimensions,
    margins,
  );
  const { top: mTop, left: mLeft } = stableMargins;

  const { bands, max, min } = useMemo(
    () => computeBands(data, configKeys, stackType),
    [data, configKeys, stackType],
  );

  const xBand = useMemo(
    () => buildBandScale(data.length, plotWidth),
    [data.length, plotWidth],
  );
  const bandwidth = xBand.bandwidth();
  const xCenter = useCallback(
    (i: number) => (xBand(i) ?? 0) + bandwidth / 2,
    [xBand, bandwidth],
  );
  const indexAtX = useCallback(
    (px: number) => indexAtBand(px, data.length, plotWidth),
    [data.length, plotWidth],
  );
  const stacked = stackType === "stacked" || stackType === "percent";
  const barSlot = useCallback(
    (i: number, si: number, n: number) => {
      const center = xCenter(i);
      if (stacked) {
        const w = bandwidth * 0.9;
        return { x: center - w / 2, width: w };
      }
      const slot = bandwidth / Math.max(n, 1);
      return {
        x: center - bandwidth / 2 + si * slot + slot * 0.08,
        width: slot * 0.84,
      };
    },
    [xCenter, stacked, bandwidth],
  );
  const y = useMemo(
    () => buildYScale(min, max, plotHeight),
    [min, max, plotHeight],
  );

  const seedOf = useCallback(
    (key: string) => seedOfColor(config[key]?.color),
    [config],
  );

  const common: CommonChart = useMemo(
    () => ({
      names: configKeys,
      selectedDataKey,
      selectDataKey,
      setFocusDataKey,
      hoverIndex,
      ready,
      tooltipLeft: Math.max(48, Math.min(plotWidth + mLeft - 48, cursorX)),
      // Follow the highest hovered node so the card rides the data path, but
      // keep enough headroom that the upward-lifted card never clips the top.
      tooltipTop: (() => {
        const floor = mTop + 44;
        if (hoverIndex == null) return floor;
        let minY = Number.POSITIVE_INFINITY;
        for (const key of configKeys) {
          const b = bands[key]?.[hoverIndex];
          if (b) minY = Math.min(minY, y(b[1]));
        }
        if (!Number.isFinite(minY)) return floor;
        return Math.max(floor, mTop + minY);
      })(),
      heading: (i, labelKey) =>
        labelKey
          ? String((data[i]?.[labelKey] as string | number | undefined) ?? "")
          : null,
      itemsAt: (i) =>
        configKeys.map((name) => {
          const raw = data[i]?.[name];
          return {
            name,
            label: config[name]?.label ?? name,
            value: typeof raw === "number" ? raw : 0,
            seed: seedOf(name),
            dimmed: (() => {
              const emphasis = selectedDataKey ?? focusDataKey;
              return emphasis !== null && emphasis !== name;
            })(),
          };
        }),
    }),
    [
      configKeys,
      config,
      seedOf,
      selectedDataKey,
      selectDataKey,
      focusDataKey,
      setFocusDataKey,
      hoverIndex,
      ready,
      plotWidth,
      mLeft,
      mTop,
      cursorX,
      bands,
      y,
      data,
    ],
  );

  return useMemo<ChartContextValue>(
    () => ({
      config,
      configKeys,
      data,
      dataLength: data.length,
      stackType,
      margins: stableMargins,
      plot: { width: plotWidth, height: plotHeight },
      ready,
      xCenter,
      indexAtX,
      barSlot,
      y,
      bands,
      selectedDataKey,
      selectDataKey,
      focusDataKey,
      hoverIndex,
      setHoverIndex,
      setCursorX,
      isMouseInChart,
      setMouseInChart,
      hovered,
      bloom,
      bloomOnHover,
      seriesSpecs,
      registerSeries,
      unregisterSeries,
      animate,
      animationDuration,
      revision,
      seedOf,
      common,
    }),
    [
      config,
      configKeys,
      data,
      stackType,
      stableMargins,
      plotWidth,
      plotHeight,
      ready,
      xCenter,
      indexAtX,
      barSlot,
      y,
      bands,
      selectedDataKey,
      selectDataKey,
      focusDataKey,
      hoverIndex,
      setHoverIndex,
      setCursorX,
      isMouseInChart,
      setMouseInChart,
      hovered,
      bloom,
      bloomOnHover,
      seriesSpecs,
      registerSeries,
      unregisterSeries,
      animate,
      animationDuration,
      revision,
      seedOf,
      common,
    ],
  );
}
