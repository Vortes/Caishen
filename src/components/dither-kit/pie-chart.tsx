"use client";

import { PieCanvas } from "./pie-canvas";
import { PolarRoot, type PolarRootProps } from "./polar-root";

export type PieChartProps<TData extends object> = Omit<
  PolarRootProps<TData>,
  "Canvas" | "backDecoration"
>;

export function PieChart<TData extends object>(props: PieChartProps<TData>) {
  return <PolarRoot Canvas={PieCanvas} {...props} />;
}
