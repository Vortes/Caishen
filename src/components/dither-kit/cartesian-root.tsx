"use client";

import type { ComponentType, ReactNode } from "react";
import {
  type ChartConfig,
  ChartContext,
  type Margins,
  useChartController,
} from "./chart-context";
import {
  type ChartRow,
  CommonChartContext,
  partitionChartChildren,
} from "./common-context";
import type { BloomInput } from "./dither-paint";
import { cn } from "./lib";
import type { StackType } from "./scales";
import { useChartDimensions } from "./use-chart-dimensions";

const DEFAULT_MARGINS: Margins = {
  top: 10,
  right: 12,
  bottom: 22,
  left: 36,
};

export type CartesianChartProps<TData extends ChartRow> = {
  data: TData[];
  config: ChartConfig;
  children: ReactNode;
  stackType?: StackType;
  margins?: Partial<Margins>;
  className?: string;
  animate?: boolean;
  animationDuration?: number;
  replayToken?: number; // change to re-play the entrance without remounting
  /** Set false for a decorative sparkline: keeps the hover lift but no scrub
   * crosshair / tooltip. */
  interactive?: boolean;
  /** Parent-driven hover (e.g. the whole card/row) — lifts the fill. */
  hovered?: boolean;
  /** Glow on the dither fill. */
  bloom?: BloomInput;
  /** Only bloom while the chart is hovered. */
  bloomOnHover?: boolean;
  /** Fires with the scrubbed index as the pointer moves (null on leave). */
  onHoverChange?: (index: number | null) => void;
  defaultSelectedDataKey?: string | null;
  onSelectionChange?: (key: string | null) => void;
};

export function CartesianRoot<TData extends ChartRow>({
  Canvas,
  data,
  config,
  children,
  stackType = "default",
  margins: marginsProp,
  className,
  interactive = true,
  onHoverChange,
  ...options
}: CartesianChartProps<TData> & {
  Canvas: ComponentType;
}) {
  const { ref, size } = useChartDimensions<HTMLDivElement>();
  const margins = { ...DEFAULT_MARGINS, ...marginsProp };

  const ctx = useChartController({
    // Safe: the controller only reads row[key] for the configured series keys.
    data: data as Record<string, unknown>[],
    config,
    stackType,
    dimensions: size,
    margins,
    ...options,
  });

  const { backChildren, svgChildren, domChildren } =
    partitionChartChildren(children);

  const onMove = (clientX: number) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = clientX - rect.left - margins.left;
    const index = ctx.indexAtX(px);
    ctx.setHoverIndex(index);
    ctx.setCursorX(clientX - rect.left);
    onHoverChange?.(index);
  };

  return (
    <ChartContext value={ctx}>
      <CommonChartContext value={ctx.common}>
        <div
          ref={ref}
          className={cn("relative h-full w-full", className)}
          onPointerEnter={() => ctx.setMouseInChart(true)}
          onPointerMove={interactive ? (e) => onMove(e.clientX) : undefined}
          onPointerLeave={() => {
            ctx.setMouseInChart(false);
            ctx.setHoverIndex(null);
            onHoverChange?.(null);
          }}
        >
          {ctx.ready && backChildren.length > 0 && (
            <svg
              width={size.width}
              height={size.height}
              className="absolute inset-0 overflow-visible"
              aria-hidden
              role="presentation"
            >
              <g transform={`translate(${margins.left},${margins.top})`}>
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
    </ChartContext>
  );
}
