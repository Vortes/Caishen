"use client";

import { useMemo } from "react";
import { DitherCanvas } from "./dither-canvas";
import { BAYER, backingSize, easeInOutCubic, OFF_TIER } from "./dither-paint";
import { rgb } from "./palette";
import { pieAngle, sliceAtAngle, TAU, TOP } from "./polar";
import { usePolarChart } from "./polar-context";

const POP = 6; // px the hovered slice bulges outward

/**
 * Dither canvas for pie / donut charts. Each backing pixel is mapped back to
 * plot space, tested for its slice by angle, and filled with the ordered-dither
 * scatter — dense at the outer edge, thinning toward the centre — capped by a
 * bright arc on the rim. The pie sweeps in clockwise on mount; the hovered slice
 * bulges outward with a brighter rim while the rest dim.
 */
export function PieCanvas() {
  const ctx = usePolarChart();
  const { width, height } = ctx.plot;
  const { cols, rows } = backingSize(width, height);

  const { pie: slices, innerRadius, variantOf } = ctx;
  const signature = useMemo(
    () =>
      `${innerRadius}|${slices.map((slice) => variantOf(slice.name)).join(",")}`,
    [innerRadius, slices, variantOf],
  );

  return (
    <DitherCanvas
      chart={ctx}
      cols={cols}
      rows={rows}
      signature={signature}
      paint={(c, { progress, intensity, popEase, previousProgress }) => {
        const cx = ctx.center.x;
        const cy = ctx.center.y;
        const outerR = ctx.outerRadius;
        const innerR = ctx.innerRadius;
        const revealAngle = TOP + easeInOutCubic(progress) * TAU;

        const maxRadius = outerR + POP * popEase;
        let previousAngle = -Infinity;
        let left = 0,
          right = cols,
          top = 0,
          bottom = rows;
        if (previousProgress !== undefined) {
          previousAngle = TOP + easeInOutCubic(previousProgress) * TAU;
          // Bound the new wedge around its midpoint. Half the ring thickness
          // plus half the outer arc covers every cell, even on a skipped frame.
          const mid = (previousAngle + revealAngle) / 2;
          const radius = (innerR + outerR) / 2;
          const pad =
            (outerR - innerR + outerR * (revealAngle - previousAngle)) / 2;
          const x = cx + radius * Math.cos(mid);
          const y = cy + radius * Math.sin(mid);
          left = Math.max(0, Math.floor(((x - pad) * cols) / width));
          right = Math.min(cols, Math.ceil(((x + pad) * cols) / width));
          top = Math.max(0, Math.floor(((y - pad) * rows) / height));
          bottom = Math.min(rows, Math.ceil(((y + pad) * rows) / height));
        }

        for (let y = top; y < bottom; y++) {
          const py = ((y + 0.5) * height) / rows;
          for (let x = left; x < right; x++) {
            const px = ((x + 0.5) * width) / cols;
            const dx = px - cx;
            const dy = py - cy;
            const r = Math.hypot(dx, dy);
            if (r < innerR || r > maxRadius) continue;
            const angle = pieAngle(dx, dy);
            if (angle <= previousAngle || angle > revealAngle) continue;
            const si = sliceAtAngle(slices, angle);
            if (si < 0) continue;
            const slice = slices[si]!;
            const active = ctx.hoverIndex === si;
            const localOuter = active ? outerR + POP * popEase : outerR;
            if (r > localOuter) continue;

            const seed = ctx.seedOf(slice.name);
            const variant = ctx.variantOf(slice.name);
            const emphasis = ctx.selectedDataKey ?? ctx.focusDataKey;
            const selDim =
              emphasis !== null && emphasis !== slice.name ? 0.3 : 1;
            const it = intensity + (active ? 0.4 * popEase : 0);

            // Bright rim on the outer edge — thicker on the hovered slice.
            if (localOuter - r < (active ? 1.4 + popEase : 1.4)) {
              c.fillStyle = rgb(seed.fill, selDim);
              c.fillRect(x, y, 1, 1);
              continue;
            }
            const density = (r - innerR) / Math.max(localOuter - innerR, 1);
            const bias = variant === "dotted" ? 0.12 : 0;
            if (variant === "hatched" && ((x + y) & 3) >= 2) continue;
            const lit =
              variant === "solid" ||
              density > BAYER[y & 3]![x & 3]! - 0.1 * it - bias;
            if (variant === "dotted" && !lit) continue;
            // Density → opacity (see the colour-vs-opacity note in dither-paint);
            // off cells drop to a faint tier, never a hole to the background.
            const k = (0.35 + density * 0.65) * (1 + 0.22 * it);
            const alpha = Math.min(1, (lit ? k : k * OFF_TIER) * selDim);
            c.fillStyle = rgb(seed.fill, alpha);
            c.fillRect(x, y, 1, 1);
          }
        }
      }}
    />
  );
}
