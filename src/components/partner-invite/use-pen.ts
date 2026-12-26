import {
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { LANDING, type Point } from "./geometry";
import type { Stroke } from "./ink";
import type { Sound } from "./sound";

// Signing: each press of the pen lays a stroke, timed so its width follows
// the pen's speed, and dries once the pen lifts.
export function usePen(sound: Sound | null) {
  const svg = useRef<SVGSVGElement>(null);
  const toCard = (event: ReactPointerEvent): Point => {
    const matrix = svg.current!.getScreenCTM()!.inverse();
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      matrix,
    );
    return { x: point.x - LANDING.x, y: point.y - LANDING.y };
  };
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  // When the pen went down, and where it was last, for how fast it moves.
  const drawing = useRef<{
    pointerId: number;
    start: number;
    last: Point & { at: number };
  } | null>(null);

  const penDown = (event: ReactPointerEvent<Element>) => {
    event.stopPropagation();
    if (drawing.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const at = performance.now();
    const point = toCard(event);
    drawing.current = {
      pointerId: event.pointerId,
      start: at,
      last: { ...point, at },
    };
    sound?.nibDown();
    setStrokes((all) => [...all, { points: [{ ...point, t: 0 }], dried: -1 }]);
  };
  const penMove = (event: ReactPointerEvent<Element>) => {
    const pen = drawing.current;
    if (pen?.pointerId !== event.pointerId) return;
    const time = performance.now();
    const point = { ...toCard(event), t: time - pen.start };
    const dt = time - pen.last.at;
    if (dt > 0)
      sound?.nib(
        Math.hypot(point.x - pen.last.x, point.y - pen.last.y) / dt,
        dt / 1000,
      );
    pen.last = { x: point.x, y: point.y, at: time };
    setStrokes((all) => {
      const last = all[all.length - 1]!;
      return [
        ...all.slice(0, -1),
        { ...last, points: [...last.points, point] },
      ];
    });
  };
  const finish = () => {
    if (!drawing.current) return;
    drawing.current = null;
    sound?.nibUp();
    const lifted = performance.now();
    setStrokes((all) =>
      all.map((stroke) =>
        stroke.dried < 0 ? { ...stroke, dried: lifted } : stroke,
      ),
    );
  };
  const penUp = (event: ReactPointerEvent) => {
    if (event.pointerId === drawing.current?.pointerId) finish();
  };
  const replace = (next: Stroke[]) => {
    finish();
    setStrokes(next);
  };

  return {
    svg,
    toCard,
    strokes,
    finish,
    undo: () => replace(strokes.slice(0, -1)),
    clear: () => replace([]),
    replace,
    handlers: {
      onPointerDown: penDown,
      onPointerMove: penMove,
      onPointerUp: penUp,
      onPointerCancel: penUp,
      onLostPointerCapture: penUp,
    },
  };
}
