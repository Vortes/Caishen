import { inviteConfig } from "./config";
import { clamp, lerp } from "./motion";
import { random } from "./random";

export type Point = { x: number; y: number };
// A part of the scene in view, in scene units.
export type View = { x: number; y: number; width: number; height: number };

// The scene is drawn in a fixed 1200 × 760 box; the card lands in the middle.
export const SCENE = { width: 1200, height: 760 };
export const CARD = { width: 560, height: 340 };
export const LANDING = { x: 600, y: 360 };
// The 3D camera sits this far straight above the middle of the scene.
export const CAMERA_DISTANCE = 1600;

// How the scene sits in a stage of this size. Landscape stages see the
// whole scene, scaled to fit. Portrait stages crop the sides, down to the
// card and a margin on a phone, so the card fills the width instead of
// shrinking to a third of it. The scene's middle stays in the middle.
export function sceneFit(width: number, height: number) {
  const portrait = clamp((width / height - 0.6) / 0.4);
  const shown = lerp(CARD.width + 60, SCENE.width, portrait);
  const scale = Math.min(width / shown, height / SCENE.height);
  const viewWidth = width / scale;
  const viewHeight = height / scale;
  const view: View = {
    x: (SCENE.width - viewWidth) / 2,
    y: (SCENE.height - viewHeight) / 2,
    width: viewWidth,
    height: viewHeight,
  };
  return { scale, view };
}

const hw = CARD.width / 2;
const hh = CARD.height / 2;

const p = (x: number, y: number): Point => ({ x, y });

// Deckle: a handmade sheet's edge is never straight. Points only move
// inward, so the card keeps its size.
function deckleOutline(): Point[] {
  const rng = random(inviteConfig.seed, "deckle");
  const amount = inviteConfig.paper.deckle;
  const points: Point[] = [];
  const edge = (from: Point, to: Point, inward: Point) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(2, Math.round(length / 5));
    let drift = 0;
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      drift = drift * 0.6 + rng() * 0.4;
      const depth = drift * amount;
      points.push({
        x: lerp(from.x, to.x, t) + inward.x * depth,
        y: lerp(from.y, to.y, t) + inward.y * depth,
      });
    }
  };
  edge(p(-hw, -hh), p(hw, -hh), p(0, 1));
  edge(p(hw, -hh), p(hw, hh), p(-1, 0));
  edge(p(hw, hh), p(-hw, hh), p(0, -1));
  edge(p(-hw, hh), p(-hw, -hh), p(1, 0));
  return points;
}

// The card's deckled outline, in card coordinates, and as an SVG path.
export const DECKLE = deckleOutline();
export const DECKLE_PATH =
  DECKLE.map(
    (point, index) =>
      `${index ? "L" : "M"}${point.x.toFixed(2)} ${point.y.toFixed(2)}`,
  ).join(" ") + " Z";
