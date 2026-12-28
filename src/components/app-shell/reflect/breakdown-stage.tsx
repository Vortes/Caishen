"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { RingSkeleton } from "./ring-skeleton";
import styles from "./reflect.module.css";

// Spending Breakdown's ring leads the page, as in YNAB: alone, it takes all
// the room the report offers; with the list under it, the column's width.
// Either way it leaves space for the slice labels around it.
const RING = { min: 320, max: 640 };
export const LABEL = { gap: 22, height: 36, room: 180 };

// The ring's diameter and the stage around it. Filling, the stage is the
// frame's height; otherwise it's as tall as the ring and its labels.
export function stageSize(width: number, height: number, fill: boolean) {
  const labelled = width >= RING.min + LABEL.room * 2;
  const labels = labelled ? LABEL.height * 2 : 0;
  const across = labelled ? width - LABEL.room * 2 : width;
  const ring = Math.max(
    0,
    Math.round(
      fill ? Math.min(across, height - labels) : Math.min(RING.max, across),
    ),
  );
  return { labelled, ring, height: fill ? height : ring + labels };
}

export function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Measured before the first paint: the observer's first report comes
    // after it, and a ring drawn at zero size for a frame flashes.
    const { width, height } = element.getBoundingClientRect();
    setSize({ width, height });
    const observer = new ResizeObserver(([entry]) =>
      setSize({
        width: entry?.contentRect.width ?? 0,
        height: entry?.contentRect.height ?? 0,
      }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

// The stage while spending loads, at the size the ring will take, so
// nothing moves when it arrives. The ring is a dithered bone; the
// center keeps its label and holds the total's line empty.
export function BreakdownSkeleton({ fill }: { fill: boolean }) {
  const [frame, size] = useSize();
  const { ring, height } = stageSize(size.width, size.height, fill);
  return (
    <div
      ref={frame}
      aria-hidden
      className={styles.stageFrame}
      style={fill ? undefined : { height }}
    >
      {size.width > 0 && (
        <div className={styles.stage}>
          <div
            className={styles.ditherDonut}
            style={{ width: ring, height: ring }}
          >
            <RingSkeleton size={ring} />
            <div className={styles.donutCenter}>
              <span>Total spending</span>
              <strong />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
