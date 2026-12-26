"use client";

import { BarCanvas } from "./bar-canvas";
import { type CartesianChartProps, CartesianRoot } from "./cartesian-root";

/** Composable dither **bar** chart — `<Bar>` series, grouped or stacked. */
export function BarChart<TData extends object>(
  props: CartesianChartProps<TData>,
) {
  return <CartesianRoot Canvas={BarCanvas} {...props} />;
}
