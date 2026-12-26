export type Rgb = [number, number, number];

export type DitherColor =
  "green" | "blue" | "purple" | "pink" | "orange" | "red" | "grey";

export type Seed = { fill: Rgb };

export const PALETTE: Record<DitherColor, Seed> = {
  green: { fill: [40, 210, 110] },
  blue: { fill: [53, 143, 243] },
  purple: { fill: [150, 110, 255] },
  pink: { fill: [240, 90, 190] },
  orange: { fill: [255, 150, 50] },
  red: { fill: [240, 70, 70] },
  grey: { fill: [92, 92, 100] },
};

export const rgb = ([r, g, b]: Rgb, alpha = 1) =>
  `rgba(${r},${g},${b},${alpha})`;

export const seedOfColor = (color: DitherColor | undefined) =>
  PALETTE[color ?? "grey"];
