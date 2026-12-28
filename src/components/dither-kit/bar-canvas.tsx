"use client";

import { useMemo } from "react";
import { useChartPart } from "./chart-context";
import { DitherCanvas } from "./dither-canvas";
import {
  backingSize,
  clamp01,
  easeOutCubic,
  paintColumn,
} from "./dither-paint";

type Bars = { top: number[]; base: number[] }; // per data index, in backing rows

// Fraction of the timeline spent staggering bar starts — the rest is each bar's
// own grow window, so the rise sweeps across the chart as a wave.
const STAGGER = 0.55;

/**
 * Dither canvas for bar charts. Each category owns a band; grouped series split
 * it into side-by-side bars, stacked series share its full width and pile in y.
 * Every bar is filled with the shared {@link paintColumn} ordered dither. Bars
 * grow up from their base in a staggered left-to-right wave (eased), and the
 * hovered category lifts while the rest dim.
 */
export function BarCanvas() {
  const ctx = useChartPart("BarCanvas", "bar");
  const { width, height } = ctx.plot;
  const { cols, rows } = backingSize(width, height);
  const { ready, configKeys, bands, y, stackType, seriesSpecs } = ctx;

  // A change in hover must not rebuild every band's geometry.
  const targets = useMemo(() => {
    const out: Record<string, Bars> = {};
    if (!ready) return out;
    for (const key of configKeys) {
      const band = bands[key];
      if (!band) continue;
      out[key] = {
        top: band.map((b) => (y(b[1]) / height) * (rows - 1)),
        base: band.map((b) => (y(b[0]) / height) * (rows - 1)),
      };
    }
    return out;
  }, [ready, configKeys, bands, y, height, rows]);

  const signature = useMemo(
    () =>
      `${stackType}|${configKeys.map((key) => seriesSpecs[key]?.variant ?? "").join(",")}`,
    [stackType, configKeys, seriesSpecs],
  );
  const fx = cols / Math.max(width, 1);

  return (
    <DitherCanvas
      chart={ctx}
      cols={cols}
      rows={rows}
      signature={signature}
      paint={(c, { progress, intensity }) => {
        const stacked =
          ctx.stackType === "stacked" || ctx.stackType === "percent";
        configKeys.forEach((key, si) => {
          const t = targets[key];
          if (!t) return;
          const seed = ctx.seedOf(key);
          const variant = ctx.seriesSpecs[key]?.variant ?? "gradient";
          const emphasis = ctx.selectedDataKey ?? ctx.focusDataKey;
          const selDim = emphasis !== null && emphasis !== key ? 0.3 : 1;
          for (let i = 0; i < ctx.dataLength; i++) {
            const bp = barProgress(i, ctx.dataLength, progress);
            const base = t.base[i] ?? rows - 1;
            const grown = base + ((t.top[i] ?? base) - base) * bp;
            // Bars grow from the zero baseline toward the value. Positive values
            // sit above the baseline (smaller pixel), negative ones below it —
            // paintColumn wants the higher edge first, so order the pair.
            const top = Math.min(grown, base);
            const bottom = Math.max(grown, base);
            const active = ctx.hoverIndex === i;
            const hoverDim =
              ctx.hoverIndex != null && !active && ctx.isMouseInChart ? 0.5 : 1;
            const slot = ctx.barSlot(i, si, configKeys.length);
            const c0 = Math.round(slot.x * fx);
            const c1 = Math.round((slot.x + slot.width) * fx);
            for (let x = c0; x < c1; x++) {
              paintColumn(c, x, top, bottom, seed, {
                variant,
                intensity: intensity + (active ? 0.4 : 0),
                dim: selDim * hoverDim,
                stacked,
              });
            }
          }
        });
      }}
    />
  );
}

function barProgress(i: number, len: number, progress: number) {
  const start = len > 1 ? (i / (len - 1)) * STAGGER : 0;
  return easeOutCubic(clamp01((progress - start) / (1 - STAGGER)));
}
