"use client";

import { type ReactNode, useEffect } from "react";
import { type AreaVariant, useChartPart } from "./chart-context";

export type BarProps = {
  dataKey: string;
  variant?: AreaVariant;
  isClickable?: boolean;
  /** A drill action replaces the chart's persistent series selection. */
  onClick?: () => void;
  children?: ReactNode;
};

/**
 * One bar series. The dithered bars are painted on the canvas; this registers
 * the series and lays transparent hit rects over interactive bars using the
 * shared `barSlot` geometry so clicks line up with the pixels.
 */
export function Bar({
  dataKey,
  variant = "gradient",
  isClickable = false,
  onClick,
  children,
}: BarProps) {
  const ctx = useChartPart("Bar", "bar");
  const { registerSeries, unregisterSeries } = ctx;

  if (process.env.NODE_ENV !== "production" && !ctx.config[dataKey]) {
    console.warn(
      `<Bar dataKey="${dataKey}" />: "${dataKey}" is not in the chart \`config\`. Add it so the series has a colour and label.`,
    );
  }

  useEffect(() => {
    registerSeries({ dataKey, variant });
    return () => unregisterSeries(dataKey);
  }, [dataKey, variant, registerSeries, unregisterSeries]);

  const band = ctx.bands[dataKey];
  if (!band) return null;

  const si = ctx.configKeys.indexOf(dataKey);
  const n = ctx.configKeys.length;
  const activate =
    onClick ??
    (isClickable
      ? () =>
          ctx.selectDataKey(ctx.selectedDataKey === dataKey ? null : dataKey)
      : undefined);

  return (
    <>
      {activate &&
        band.map((b, i) => {
          const slot = ctx.barSlot(i, si, n);
          const top = ctx.y(b[1]);
          const base = ctx.y(b[0]);
          return (
            <rect
              key={i}
              x={slot.x}
              y={Math.min(top, base)}
              width={slot.width}
              height={Math.abs(base - top)}
              fill="transparent"
              style={{ cursor: "pointer" }}
              onClick={activate}
            />
          );
        })}
      {children}
    </>
  );
}
