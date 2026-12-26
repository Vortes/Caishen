"use client";

import { createContext, use, useCallback, useMemo, useState } from "react";
import {
  type AreaVariant,
  type ChartConfig,
  type Margins,
  useRevision,
} from "./chart-context";
import type { CommonChart } from "./common-context";
import type { BloomInput } from "./dither-paint";
import type { Seed } from "./palette";
import { seedOfColor } from "./palette";
import { type PieSlice, pieSlices } from "./polar";
import { type Dimensions, useChartPlot } from "./use-chart-dimensions";

type Row = Record<string, unknown>;

export type PolarChartContextValue = {
  ready: boolean;
  plot: { width: number; height: number };
  margins: Margins;
  center: { x: number; y: number };
  outerRadius: number;
  innerRadius: number;
  animate: boolean;
  animationDuration: number;
  revision: number;
  bloom: BloomInput;
  bloomOnHover: boolean;

  seedOf: (key: string) => Seed;
  variantOf: (key: string) => AreaVariant;
  registerVariant: (key: string, variant: AreaVariant) => void;
  unregisterVariant: (key: string) => void;

  selectedDataKey: string | null;
  focusDataKey: string | null;
  hoverIndex: number | null;
  setHoverIndex: (i: number | null) => void;
  setCursor: (px: number, py: number) => void;
  isMouseInChart: boolean;
  setMouseInChart: (over: boolean) => void;

  pie: PieSlice[];
  common: CommonChart;
};

const PolarChartContext = createContext<PolarChartContextValue | null>(null);

export function usePolarChart(part = "PieCanvas") {
  const ctx = use(PolarChartContext);
  if (!ctx) throw new Error(`<${part} /> must be used within <PieChart />.`);
  return ctx;
}

export { PolarChartContext };

export function usePolarController({
  data,
  config,
  dataKey,
  nameKey,
  innerRadiusRatio,
  dimensions,
  margins,
  animate = true,
  animationDuration = 900,
  replayToken = 0,
  bloom = "off",
  bloomOnHover = false,
  defaultSelectedDataKey = null,
  onSelectionChange,
}: {
  data: Row[];
  config: ChartConfig;
  dataKey: string;
  nameKey: string;
  innerRadiusRatio: number;
  dimensions: Dimensions;
  margins: Margins;
  animate?: boolean;
  animationDuration?: number;
  replayToken?: number;
  bloom?: BloomInput;
  bloomOnHover?: boolean;
  defaultSelectedDataKey?: string | null;
  onSelectionChange?: (key: string | null) => void;
}): PolarChartContextValue {
  const revision = useRevision(data, replayToken);

  const [selectedDataKey, setSelectedDataKey] = useState<string | null>(
    defaultSelectedDataKey,
  );
  const [focusDataKey, setFocusDataKey] = useState<string | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [cursorX, setCursorX] = useState(0);
  const [cursorY, setCursorY] = useState(0);
  const [isMouseInChart, setMouseInChart] = useState(false);
  const setCursor = useCallback((px: number, py: number) => {
    setCursorX(px);
    setCursorY(py);
  }, []);
  const [variants, setVariants] = useState<Record<string, AreaVariant>>({});

  // Pie registers in an effect. Unstable callbacks would cause a registration loop.
  const registerVariant = useCallback((key: string, variant: AreaVariant) => {
    setVariants((prev) =>
      prev[key] === variant ? prev : { ...prev, [key]: variant },
    );
  }, []);
  const unregisterVariant = useCallback((key: string) => {
    setVariants((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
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
  const outerRadius = Math.max(0, Math.min(plotWidth, plotHeight) / 2 - 6);
  const innerRadius = outerRadius * innerRadiusRatio;
  const centerX = plotWidth / 2;
  const centerY = plotHeight / 2;

  const seedOf = useCallback(
    (key: string) => seedOfColor(config[key]?.color),
    [config],
  );
  const variantOf = useCallback(
    (key: string) => variants[key] ?? variants["*"] ?? "gradient",
    [variants],
  );

  const pie = useMemo(
    () => pieSlices(data, dataKey, nameKey),
    [data, dataKey, nameKey],
  );

  const common = useMemo<CommonChart>(() => {
    const tooltipLeft = Math.max(48, Math.min(plotWidth + mLeft - 48, cursorX));
    const tooltipTop = Math.max(mTop + 44, cursorY);
    const emphasis = selectedDataKey ?? focusDataKey;
    return {
      names: pie.map((slice) => slice.name),
      tooltipTop,
      selectedDataKey,
      selectDataKey,
      setFocusDataKey,
      hoverIndex,
      ready,
      tooltipLeft,
      heading: (i) => pie[i]?.name ?? null,
      itemsAt: (i) => {
        const s = pie[i];
        if (!s) return [];
        return [
          {
            name: s.name,
            label: config[s.name]?.label ?? s.name,
            value: s.value,
            seed: seedOf(s.name),
            dimmed: emphasis !== null && emphasis !== s.name,
          },
        ];
      },
    };
  }, [
    config,
    pie,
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
    cursorY,
  ]);

  return useMemo<PolarChartContextValue>(
    () => ({
      ready,
      plot: { width: plotWidth, height: plotHeight },
      margins: stableMargins,
      center: { x: centerX, y: centerY },
      outerRadius,
      innerRadius,
      animate,
      animationDuration,
      revision,
      bloom,
      bloomOnHover,
      seedOf,
      variantOf,
      registerVariant,
      unregisterVariant,
      selectedDataKey,
      focusDataKey,
      hoverIndex,
      setHoverIndex,
      setCursor,
      isMouseInChart,
      setMouseInChart,
      pie,
      common,
    }),
    [
      ready,
      plotWidth,
      plotHeight,
      stableMargins,
      centerX,
      centerY,
      outerRadius,
      innerRadius,
      animate,
      animationDuration,
      revision,
      bloom,
      bloomOnHover,
      seedOf,
      variantOf,
      registerVariant,
      unregisterVariant,
      selectedDataKey,
      focusDataKey,
      hoverIndex,
      setHoverIndex,
      setCursor,
      isMouseInChart,
      setMouseInChart,
      pie,
      common,
    ],
  );
}
