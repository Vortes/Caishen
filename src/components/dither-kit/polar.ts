type Row = Record<string, unknown>;

export const TOP = -Math.PI / 2;
export const TAU = Math.PI * 2;

export type PieSlice = {
  name: string;
  value: number;
  start: number; // radians
  end: number;
  mid: number;
};

/** Slice angles from each data row's value under `dataKey`, named by `nameKey`. */
export function pieSlices(
  data: Row[],
  dataKey: string,
  nameKey: string,
): PieSlice[] {
  const vals = data.map((r) => Math.max(0, Number(r[dataKey]) || 0));
  const total = vals.reduce((a, b) => a + b, 0) || 1;
  let a = TOP;
  return data.map((r, i) => {
    const span = (vals[i]! / total) * TAU;
    const slice = {
      name: String((r[nameKey] as string | number | undefined) ?? i),
      value: vals[i]!,
      start: a,
      end: a + span,
      mid: a + span / 2,
    };
    a += span;
    return slice;
  });
}

// Measure clockwise from the top, in the same range as pieSlices.
export function pieAngle(dx: number, dy: number) {
  let angle = Math.atan2(dy, dx);
  if (angle < TOP) angle += TAU;
  if (angle >= TOP + TAU) angle -= TAU;
  return angle;
}

export function sliceAtAngle(slices: PieSlice[], angle: number): number {
  return slices.findIndex((s) => angle >= s.start && angle < s.end);
}
