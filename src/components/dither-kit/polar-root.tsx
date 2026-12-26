"use client";

import type { ComponentType, ReactNode } from "react";
import type { ChartConfig, Margins } from "./chart-context";
import {
  type ChartRow,
  CommonChartContext,
  partitionChartChildren,
} from "./common-context";
import type { BloomInput } from "./dither-paint";
import { cn } from "./lib";
import { pieAngle, sliceAtAngle } from "./polar";
import { PolarChartContext, usePolarController } from "./polar-context";
import { useChartDimensions } from "./use-chart-dimensions";

const DEFAULT_POLAR_MARGINS: Margins = {
  top: 22,
  right: 14,
  bottom: 14,
  left: 14,
};

export type PolarRootProps<TData extends ChartRow> = {
  Canvas: ComponentType;
  backDecoration?: ReactNode;
  data: TData[];
  config: ChartConfig;
  children: ReactNode;
  dataKey: string;
  nameKey: string;
  innerRadius?: number; // 0–1 ratio (donut); pie only
  margins?: Partial<Margins>;
  className?: string;
  animate?: boolean;
  animationDuration?: number;
  replayToken?: number;
  bloom?: BloomInput;
  bloomOnHover?: boolean;
  defaultSelectedDataKey?: string | null;
  onSelectionChange?: (key: string | null) => void;
};

export function PolarRoot<TData extends ChartRow>({
  Canvas,
  backDecoration,
  data,
  config,
  children,
  dataKey,
  nameKey,
  innerRadius = 0,
  margins: marginsProp,
  className,
  ...options
}: PolarRootProps<TData>) {
  const { ref, size } = useChartDimensions<HTMLDivElement>();
  const margins = { ...DEFAULT_POLAR_MARGINS, ...marginsProp };

  const ctx = usePolarController({
    // Safe: the controller only reads row[key] for the configured keys.
    data: data as Record<string, unknown>[],
    config,
    dataKey,
    nameKey,
    innerRadiusRatio: innerRadius,
    dimensions: size,
    margins,
    ...options,
  });

  const { backChildren, svgChildren, domChildren } =
    partitionChartChildren(children);

  const onMove = (clientX: number, clientY: number) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dx = clientX - rect.left - margins.left - ctx.center.x;
    const dy = clientY - rect.top - margins.top - ctx.center.y;
    const r = Math.hypot(dx, dy);
    const inside = r <= ctx.outerRadius && r >= ctx.innerRadius;
    const i = inside ? sliceAtAngle(ctx.pie, pieAngle(dx, dy)) : -1;
    ctx.setHoverIndex(i >= 0 ? i : null);
    ctx.setCursor(clientX - rect.left, clientY - rect.top);
  };

  return (
    <PolarChartContext value={ctx}>
      <CommonChartContext value={ctx.common}>
        <div
          ref={ref}
          className={cn("relative h-full w-full", className)}
          onPointerEnter={() => ctx.setMouseInChart(true)}
          onPointerMove={(e) => onMove(e.clientX, e.clientY)}
          onPointerLeave={() => {
            ctx.setMouseInChart(false);
            ctx.setHoverIndex(null);
          }}
        >
          {ctx.ready && (backDecoration != null || backChildren.length > 0) && (
            <svg
              width={size.width}
              height={size.height}
              className="absolute inset-0 overflow-visible"
              aria-hidden
              role="presentation"
            >
              <g transform={`translate(${margins.left},${margins.top})`}>
                {backDecoration}
                {backChildren}
              </g>
            </svg>
          )}
          <Canvas />
          {ctx.ready && (
            <svg
              width={size.width}
              height={size.height}
              className="absolute inset-0 overflow-visible"
              role="img"
              aria-label="Chart"
            >
              <g transform={`translate(${margins.left},${margins.top})`}>
                {svgChildren}
              </g>
            </svg>
          )}
          {domChildren}
        </div>
      </CommonChartContext>
    </PolarChartContext>
  );
}
