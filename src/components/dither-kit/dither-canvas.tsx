"use client";

import { useEffect, useRef } from "react";
import type { ChartContextValue } from "./chart-context";
import { bloomLayerStyle, prefersReducedMotion } from "./dither-paint";
import type { PolarChartContextValue } from "./polar-context";

type Frame = {
  progress: number;
  intensity: number;
  popEase: number;
  // When set, the canvas already holds the pie through this progress.
  previousProgress?: number;
};

export function DitherCanvas({
  chart,
  cols,
  rows,
  signature,
  paint,
}: {
  chart: ChartContextValue | PolarChartContextValue;
  cols: number;
  rows: number;
  signature: string;
  paint: (context: CanvasRenderingContext2D, frame: Frame) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bloomRef = useRef<HTMLCanvasElement>(null);
  const { width, height } = chart.plot;
  // Bar targets use backing rows. Pie radii also depend on the CSS height.
  const pieHeight = "pie" in chart ? height : undefined;
  const bloomEnabled = chart.bloom !== "off";
  const hovered = chart.isMouseInChart || ("hovered" in chart && chart.hovered);
  const bloom = bloomLayerStyle(chart.bloom, !chart.bloomOnHover || hovered);

  // A resize restarts the loop but must not replay the entrance.
  const entrance = useRef({ revision: -1, start: 0, animate: false });
  const wake = useRef<(() => void) | null>(null);
  const latest = useRef({ chart, hovered, signature, paint });
  useEffect(() => {
    latest.current = { chart, hovered, signature, paint };
    wake.current?.();
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    canvas.width = cols;
    canvas.height = rows;

    const bloomCanvas = bloomRef.current;
    const bloomContext = bloomCanvas?.getContext("2d");
    if (bloomCanvas) {
      bloomCanvas.width = cols;
      bloomCanvas.height = rows;
    }

    const reduce = prefersReducedMotion();
    const duration = latest.current.chart.animationDuration;
    let raf: number | undefined;
    let lastProgress = -1;
    let sweepChart: PolarChartContextValue | undefined;
    let lastSelected: string | null | undefined;
    let lastHover: number | null | undefined;
    let lastSignature: string | undefined;
    let lastSeedOf = latest.current.chart.seedOf;
    let intensity = 0;
    let popEase = 0;

    const schedule = () => {
      raf ??= requestAnimationFrame(draw);
    };
    const draw = (now: number) => {
      raf = undefined;
      const { chart, hovered, signature, paint } = latest.current;
      if (!chart.ready) return;

      if (bloomContext && (!chart.bloomOnHover || hovered)) {
        bloomContext.clearRect(0, 0, cols, rows);
        bloomContext.drawImage(canvas, 0, 0);
      }
      if (chart.revision !== entrance.current.revision) {
        entrance.current = {
          revision: chart.revision,
          start: now,
          animate: chart.animate && !reduce,
        };
        lastProgress = -1;
      }
      const { start, animate } = entrance.current;
      const progress = animate ? Math.min(1, (now - start) / duration) : 1;
      const selected = chart.selectedDataKey ?? chart.focusDataKey;
      const hoverChanged = chart.hoverIndex !== lastHover;
      let changed =
        progress !== lastProgress ||
        selected !== lastSelected ||
        hoverChanged ||
        chart.seedOf !== lastSeedOf ||
        signature !== lastSignature;

      const target = hovered ? 1 : 0;
      if (Math.abs(intensity - target) > 0.001) {
        intensity += (target - intensity) * (reduce ? 1 : 0.16);
        changed = true;
      } else intensity = target;

      if ("pie" in chart) {
        if (hoverChanged) popEase = 0;
        const popTarget = chart.hoverIndex !== null ? 1 : 0;
        if (Math.abs(popEase - popTarget) > 0.001) {
          popEase += (popTarget - popEase) * (reduce ? 1 : 0.22);
          changed = true;
        } else popEase = popTarget;
      }

      if (!changed) {
        if (progress < 1) schedule();
        return;
      }
      // Only the reveal moves during an uninterrupted pie entrance. A new
      // chart, interaction, replay or resize needs a fresh canvas instead.
      const sweep =
        "pie" in chart && chart.hoverIndex === null && intensity === 0
          ? chart
          : undefined;
      const previousProgress =
        sweep &&
        sweep === sweepChart &&
        lastProgress >= 0 &&
        progress > lastProgress
          ? lastProgress
          : undefined;
      sweepChart = progress < 1 ? sweep : undefined;
      lastProgress = progress;
      lastSelected = selected;
      lastHover = chart.hoverIndex;
      lastSignature = signature;
      lastSeedOf = chart.seedOf;
      if (previousProgress === undefined) context.clearRect(0, 0, cols, rows);
      paint(context, { progress, intensity, popEase, previousProgress });
      // One trailing frame lets bloom copy the settled image before going idle.
      schedule();
    };

    wake.current = schedule;
    schedule();
    return () => {
      wake.current = null;
      if (raf !== undefined) cancelAnimationFrame(raf);
    };
  }, [cols, rows, width, pieHeight, bloomEnabled]);

  const pos = {
    left: chart.margins.left,
    top: chart.margins.top,
    width,
    height,
  };
  return (
    <>
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute"
        style={{ ...pos, imageRendering: "pixelated" }}
      />
      {bloomEnabled && (
        <canvas
          ref={bloomRef}
          className="pointer-events-none absolute"
          style={{
            ...pos,
            transition: "opacity 220ms ease",
            ...(bloom ?? { opacity: 0 }),
          }}
        />
      )}
    </>
  );
}
