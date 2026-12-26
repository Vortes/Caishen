import { scaleBand, scaleLinear } from "d3-scale";
import { stack as d3Stack, stackOffsetExpand } from "d3-shape";

export type StackType = "default" | "stacked" | "percent";

type Row = Record<string, unknown>;

const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;

// Each bar's [y0, y1] comes from a zero baseline or a cumulative D3
// stack. Percent mode normalizes each stack by its total.
export function computeBands(
  data: Row[],
  keys: string[],
  stackType: StackType,
): { bands: Record<string, [number, number][]>; max: number; min: number } {
  const bands: Record<string, [number, number][]> = {};
  let max = 0;
  let min = 0;
  if (stackType === "default") {
    for (const key of keys) {
      bands[key] = data.map((row) => {
        const v = num(row[key]);
        if (v > max) max = v;
        if (v < min) min = v;
        return [0, v];
      });
    }
  } else {
    const stack = d3Stack<Row>()
      .keys(keys)
      .value((row, key) => num(row[key]));
    if (stackType === "percent") stack.offset(stackOffsetExpand);
    for (const layer of stack(data)) {
      bands[layer.key] = layer.map((point) => {
        if (point[1] > max) max = point[1];
        if (point[0] < min) min = point[0];
        return [point[0], point[1]];
      });
    }
  }
  // Keep the zero baseline at the top for purely negative data.
  if (max === 0 && min === 0) max = 1;
  return { bands, max, min };
}

/** Banded x for bar categories — each index owns a slot of `bandwidth` width. */
export function buildBandScale(length: number, plotWidth: number) {
  return scaleBand<number>()
    .domain(Array.from({ length }, (_, i) => i))
    .range([0, plotWidth])
    .paddingInner(0.28)
    .paddingOuter(0.18);
}

/** Index of the category whose band a horizontal pixel offset falls in. */
export function indexAtBand(px: number, length: number, plotWidth: number) {
  if (length <= 0 || plotWidth <= 0) return 0;
  const t = Math.max(0, Math.min(0.999, px / plotWidth));
  return Math.min(length - 1, Math.floor(t * length));
}

export function buildYScale(min: number, max: number, plotHeight: number) {
  return scaleLinear().domain([min, max]).nice().range([plotHeight, 0]);
}
