import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Matrix4,
  Mesh,
  type ShaderMaterial,
  type Texture,
  type Vector2,
} from "three";
import type { Washi } from "~/domain/invitation";
import { inviteConfig } from "./config";
import { CARD, LANDING, type Point } from "./geometry";
import { clamp, easeInOut, easeOut, lerp, smoothstep, span } from "./motion";
import { createPaperMaterial } from "./paper-material";
import { random } from "./random";
import { sealInk, sealPlacement } from "./seal";
import { timeline } from "./timeline";

// The card from the moment it tears to the moment it's taken, in 3D. A
// tear starts at the top edge and runs down: behind its tip the flap on
// the right rises toward you and curls, the left dips away, and the
// halves part. Still curled, the right flap slides over the left and
// flattens onto it as it lands, and the seal presses into the overlap.
// Then your half is peeled off and lifts away, and the sender's stays.

const hw = CARD.width / 2;
const hh = CARD.height / 2;
// The tear line has a point every ROW px, top to bottom.
const ROW = 2;
const ROWS = CARD.height / ROW;
// Fibers reach this far past the line, so each half's mesh runs past it.
const REACH = 7;
// Enough that the curl at the outer edge, where columns are sparsest,
// stays round.
const COLUMNS = 80;
// How far behind the tip the halves are fully parted.
const OPENING = 150;
// How far the flaps part while tearing.
const PARTING = 5;

// How far through the slide the flap starts flattening onto the left.
const LANDING_FROM = 0.4;

// Once the halves overlap, the seal presses into both (see timeline.bond).
// Nothing shows the stone; the paper gives under it, and the ink takes
// from the high spots of the face outward, leaving a dent that stays.
// How deep the press goes, how much dent the paper keeps, and how much
// the whole card gives.
const DEPTH = 3;
const KEPT = 0.25;
const GIVE = 0.012;
// How much higher the right half rides while sliding over, and where it
// rests on the left.
const OVER = 4;
const RESTS = 0.8;

// A peel of your half: the way it's pulled (a unit vector, card
// coordinates, y down) and how far the peeled tip has traveled. It starts
// from whichever edge or corner of the half leads in that direction.
export type Peel = { along: Point; reach: number };

// Past the fold the paper wraps over a cylinder, then runs on at the angle
// it has been lifted to: lying back across the sheet, face down, while it's
// only a curl, and standing up toward you as the peel grows, so the fold
// keeps pace with the hand instead of trailing it by half. The curl loosens
// as the peel grows. Lifted, the paper never runs quite straight: it keeps
// curling gently the way it was peeled, as a sheet held up by one edge
// does.
const LEAN = { from: 80, to: 320, end: 0.65 * Math.PI, bend: 1 / 700 };
function peelShape(reach: number) {
  const radius = 9 + reach * 0.025;
  const lift =
    Math.PI -
    (Math.PI - LEAN.end) *
      smoothstep((reach - LEAN.from) / (LEAN.to - LEAN.from));
  const arc = radius * lift;
  const bend =
    LEAN.bend * smoothstep((reach - LEAN.from) / (LEAN.to - LEAN.from));
  // The fold keeps pace with the tip until it has rolled over; then the
  // tip, out on the straight, stays about where it's held.
  const fold = reach < arc ? reach : arc + (reach - arc) / (1 - Math.cos(lift));
  return { radius, lift, arc, fold, bend };
}

// Where along the pull your half starts (its leading edge or corner), and
// how far it runs from there.
function extent(along: Point) {
  const ends = [0, hw].flatMap((x) =>
    [-hh, hh].map((y) => x * along.x + y * along.y),
  );
  const lead = Math.min(...ends);
  return { lead, length: Math.max(...ends) - lead };
}

// How far the tip travels before the fold has crossed the whole half and
// it comes free.
export function fullReach(along: Point) {
  const { length } = extent(along);
  let [low, high] = [0, 4000];
  for (let i = 0; i < 32; i++) {
    const reach = (low + high) / 2;
    const { fold, arc } = peelShape(reach);
    if (fold - arc >= length) high = reach;
    else low = reach;
  }
  return high;
}

// A peel's shape, ready to move points of your half by.
const shaped = ({ along, reach }: Peel) => ({
  along,
  lead: extent(along).lead,
  ...peelShape(reach),
});

// How far a peel moves a point of your half (its own card coordinates),
// added onto `moved`, so the card's vertices don't each make a new point.
function peelAt(
  x: number,
  y: number,
  { along, lead, radius, lift, arc, fold, bend }: ReturnType<typeof shaped>,
  moved: { x: number; y: number; z: number },
) {
  const s = x * along.x + y * along.y - lead;
  const u = fold - s;
  if (u <= 0) return;
  let to: number;
  let z: number;
  if (u < arc) {
    const turn = u / radius;
    to = fold - radius * Math.sin(turn);
    z = radius * (1 - Math.cos(turn));
  } else {
    // Turning on by `bend` per px past the cylinder.
    const past = u - arc;
    const turned = lift + bend * past;
    to = fold - radius * Math.sin(lift);
    z = radius * (1 - Math.cos(lift));
    if (bend > 0) {
      to -= (Math.sin(turned) - Math.sin(lift)) / bend;
      z += (Math.cos(lift) - Math.cos(turned)) / bend;
    } else {
      to -= past * Math.cos(lift);
      z += past * Math.sin(lift);
    }
  }
  moved.x += along.x * (to - s);
  moved.y += along.y * (to - s);
  moved.z += z;
}

// How far a peel carries your half's middle: the average of how far it
// moves each point of the half.
const SAMPLES = 12;
export function peelShift(peel: Peel) {
  const sum = { x: 0, y: 0, z: 0 };
  if (peel.reach <= 0) return sum;
  const shape = shaped(peel);
  for (let i = 0; i <= SAMPLES; i++) {
    for (let j = 0; j <= SAMPLES; j++) {
      peelAt((hw * i) / SAMPLES, -hh + (CARD.height * j) / SAMPLES, shape, sum);
    }
  }
  const count = (SAMPLES + 1) ** 2;
  return { x: sum.x / count, y: sum.y / count, z: sum.z / count };
}

// The box your half fills on its own, in its own coordinates (y down),
// fibers included; and where its middle is.
export const KEPT_BOX = {
  left: -10,
  right: hw + 2,
  top: -hh - 2,
  bottom: hh + 2,
};
const KEPT_MIDDLE = (KEPT_BOX.left + KEPT_BOX.right) / 2;
// The sender's half's box, fibers included, in card coordinates, where it lies
// on the bonded card.
export const THEIRS_BOX = {
  left: -hw - 2 + inviteConfig.seal.overlap / 2,
  right: 10 + inviteConfig.seal.overlap / 2,
  top: -hh - 2,
  bottom: hh + 2,
};
// Where your half sits on the card before it's taken, as a place for its
// middle (card coordinates, z toward you).
export const KEPT_FROM = {
  x: -inviteConfig.seal.overlap / 2 + KEPT_MIDDLE,
  y: sealPlacement.drop,
  z: RESTS,
};

// Your half once it's free: where its middle is (card coordinates, z
// toward you).
export type Kept = { x: number; y: number; z: number };

// The card at one moment. `tear` and `bond` are progress through each;
// `peels` lift your half, `keep` holds it once it's free, and `shown` is
// how much of your half shows; `shimmer` is how far a sheen has swept
// across your half (off outside 0 to 1), and `genie` how far it has poured
// into a point (card coordinates, in its own plane).
export type CardFrame = {
  tear: number;
  bond: number;
  sealWet: number;
  peels: Peel[];
  keep: Kept | null;
  shown: number;
  shimmer: number;
  genie: { progress: number; to: Point } | null;
  opacity: number;
};

// Fading in over the printed card while the tear starts, and out into the
// clouds once it's taken.
export const cardOpacity = (frame: CardFrame) =>
  span(frame.tear, 0, timeline.tear.shown) * frame.opacity;

// A neat tear still wanders: a slow drift where the hands pulled unevenly,
// and short jags where bundles of fibers gave way.
function tearLine(): Point[] {
  const rng = random(inviteConfig.seed, "tear");
  const [a, b] = [rng() * 6, rng() * 6];
  const lean = (rng() - 0.5) * 4;
  let jag = 0;
  const points: Point[] = [];
  for (let i = 0; i <= ROWS; i++) {
    const t = i / ROWS;
    jag = jag * 0.75 + (rng() - 0.5) * 1.5;
    const drift =
      2.4 * Math.sin(t * 2.3 + a) + 1.2 * Math.sin(t * 6.1 + b) + lean * t;
    points.push({
      x: (drift + jag) * inviteConfig.tear.ragged,
      y: -hh + i * ROW,
    });
  }
  return points;
}
const LINE = tearLine();
// The paper bends about the tear's overall course, not its jags, or every
// row would catch the light differently.
const COURSE = LINE.map((_, row) => {
  const near = LINE.slice(Math.max(0, row - 12), row + 13);
  return near.reduce((sum, point) => sum + point.x, 0) / near.length;
});

type Half = Mesh<BufferGeometry, ShaderMaterial> & {
  userData: { side: 1 | -1 };
};

export function createTornCard(washi: Washi) {
  const group = new Group();
  group.matrixAutoUpdate = false;
  for (const side of [-1, 1] as const) {
    const material = createPaperMaterial(washi);
    material.transparent = true;
    material.uniforms.uTear!.value = 1;
    // The right flap tears toward you; it's the one on top when they bond.
    material.uniforms.uLifted!.value = side > 0 ? 1 : 0;
    const geometry = new BufferGeometry();
    const vertices = (ROWS + 1) * (COLUMNS + 1);
    for (const [name, size] of [
      ["position", 3],
      ["rest", 2],
      ["seam", 1],
      ["torn", 1],
    ] as const) {
      geometry.setAttribute(
        name,
        new BufferAttribute(new Float32Array(vertices * size), size),
      );
    }
    const index: number[] = [];
    const at = (row: number, column: number) => row * (COLUMNS + 1) + column;
    for (let row = 0; row < ROWS; row++) {
      for (let column = 0; column < COLUMNS; column++) {
        const a = at(row, column);
        const b = at(row, column + 1);
        const c = at(row + 1, column);
        const d = at(row + 1, column + 1);
        // Columns run outward from the seam, so the halves wind opposite
        // ways; both keep the printed side facing the camera.
        if (side > 0) index.push(a, c, b, b, c, d);
        else index.push(a, b, c, b, d, c);
      }
    }
    geometry.setIndex(index);
    const mesh = new Mesh(geometry, material) as Half;
    mesh.userData.side = side;
    mesh.frustumCulled = false;
    // The right half draws over the left.
    mesh.renderOrder = side > 0 ? 2 : 1;
    group.add(mesh);
  }
  return group;
}

export function disposeTornCard(group: Group) {
  for (const child of group.children as Mesh[]) {
    child.geometry.dispose();
    (child.material as ShaderMaterial).dispose();
  }
}

export function updateTornCard(
  group: Group,
  print: Texture,
  seal: Texture,
  frame: CardFrame,
) {
  const { tear, bond } = timeline;
  const tearing = easeInOut(span(frame.tear, tear.shown, tear.torn));
  // The tip's depth below the top edge. It starts just above the card, and
  // ends far enough past the bottom that the whole tear has opened.
  const tip = lerp(-4, CARD.height + OPENING, tearing);
  const { lift } = inviteConfig.tear;
  const { overlap, size } = inviteConfig.seal;
  const placement = sealPlacement;
  // Seconds into the bond phase, which starts with the tear.
  const seconds = frame.tear * tear.duration + frame.bond * bond.duration;
  const slide = easeInOut(
    span(
      seconds,
      tear.slideFrom * tear.duration,
      tear.duration + bond.slideTo * bond.duration,
    ),
  );
  const flat = easeInOut(span(slide, LANDING_FROM, 1));
  const press = Math.sin(Math.PI * span(frame.bond, ...bond.press));
  const take = easeOut(span(frame.bond, ...bond.take));
  const dent = frame.bond >= bond.stamp ? Math.max(press, KEPT) : press;
  // Each half's offset once flat: parted by the tear, slid together, then
  // pulled apart again.
  const offset = (side: 1 | -1, gap: number) => ({
    x: lerp(side * gap, (-side * overlap) / 2, slide),
    y: side > 0 ? placement.drop * slide : 0,
    z: side > 0 ? OVER * Math.sin(Math.PI * slide) + RESTS * slide : 0,
  });
  const right = offset(1, PARTING);
  const left = offset(-1, PARTING);

  const ink = sealInk(frame.sealWet);

  const peels = frame.peels.filter((peel) => peel.reach > 0).map(shaped);

  // A seal-shaped dent, softened over a few px of paper, in a half's own
  // card coordinates.
  const half = size / 2;
  const radius = size * 0.14;
  const dentAt = (x: number, y: number, at: Point) => {
    const qx = Math.abs(x - at.x) - (half - radius);
    const qy = Math.abs(y - at.y) - (half - radius);
    const outside =
      Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
      Math.min(Math.max(qx, qy), 0) -
      radius;
    return 1 - smoothstep((outside + 3) / 6);
  };
  // The paper's shape only changes with these, so while the card sits
  // still, its vertices stay as they are.
  const shape = JSON.stringify([
    tip,
    slide,
    flat,
    dent,
    frame.peels,
    frame.keep,
    frame.genie,
  ]);
  const reshape = group.userData.shape !== shape;
  group.userData.shape = shape;
  const peeled = { x: 0, y: 0, z: 0 };
  for (const child of group.children) {
    const mesh = child as Half;
    const { side } = mesh.userData;
    // Where the seal meets this half, in its own card coordinates.
    const own = side > 0 ? right : left;
    const sealAt = { x: -own.x, y: placement.y - own.y };
    // Placed once it's free; otherwise parted, then slid over.
    const keep = side > 0 ? frame.keep : null;
    const genieing = keep && frame.genie;
    const kept = keep && keptBox(keep);
    const attributes = mesh.geometry.attributes;
    const position = attributes.position!.array as Float32Array;
    const rest = attributes.rest!.array as Float32Array;
    const seam = attributes.seam!.array as Float32Array;
    const torn = attributes.torn!.array as Float32Array;
    for (let row = 0; reshape && row <= ROWS; row++) {
      const { x: x0, y } = LINE[row]!;
      const behind = tip - (y + hh);
      const open = smoothstep(behind / OPENING);
      const reached = clamp(behind / 6);
      const width = hw - side * x0 + REACH;
      const placed = keep
        ? { x: keep.x - KEPT_MIDDLE, y: keep.y, z: keep.z }
        : offset(side, PARTING * open);
      for (let column = 0; column <= COLUMNS; column++) {
        const i = row * (COLUMNS + 1) + column;
        // Columns crowd toward the seam, where the paper bends.
        const e = -REACH + width * (column / COLUMNS) ** 1.6;
        const x = x0 + side * e;
        const bend = Math.exp(-Math.max(side * (x - COURSE[row]!), 0) / 70);
        const rise = lift * open * bend * (1 - flat);
        peeled.x = peeled.y = peeled.z = 0;
        if (side > 0) for (const peel of peels) peelAt(x, y, peel, peeled);
        let atX = x + peeled.x + placed.x;
        let atY = y + peeled.y + placed.y;
        if (genieing) {
          const poured = genie({ x: atX, y: atY }, kept!, frame.genie!);
          atX = poured.x;
          atY = poured.y;
        }
        position[i * 3] = atX;
        position[i * 3 + 1] = -atY;
        const pressed = dent > 0 ? DEPTH * dent * dentAt(x, y, sealAt) : 0;
        position[i * 3 + 2] =
          (side > 0 ? rise : -rise * 0.5) + placed.z - pressed + peeled.z;
        rest[i * 2] = y;
        rest[i * 2 + 1] = x + hw;
        seam[i] = e;
        torn[i] = reached;
      }
    }
    if (reshape) {
      for (const name of ["position", "rest", "seam", "torn"]) {
        attributes[name]!.needsUpdate = true;
      }
    }

    const u = mesh.material.uniforms;
    u.uPrint!.value = print;
    u.uSeal!.value = seal;
    u.uStamped!.value = take > 0 ? 1 : 0;
    u.uInkTake!.value = take;
    u.uDent!.value = dent;
    (u.uSealAt!.value as Vector2).set(sealAt.x, sealAt.y);
    u.uSealTilt!.value = placement.tilt;
    u.uSealSize!.value = size;
    u.uSealField!.value = ink.field;
    u.uSealPool!.value = ink.pool;
    u.uSealWet!.value = frame.sealWet;
    u.uShown!.value = side > 0 ? frame.shown : 1;
    u.uShimmer!.value = side > 0 ? frame.shimmer : -1;
    // The curled edge rides higher than the rest of the flap, so its
    // shadow is softer until it lands. Gone, or lifted free, your half
    // shades nothing.
    (u.uOver!.value as Vector2).set(
      frame.keep || !frame.shown ? 1e4 : right.x - left.x,
      right.z + lift * (1 - flat) * 0.5,
    );
  }

  group.matrix.copy(
    new Matrix4()
      .makeTranslation(LANDING.x, -LANDING.y, 0)
      // The card gives a little under the press.
      .multiply(new Matrix4().makeTranslation(0, -placement.y, 0))
      .multiply(new Matrix4().makeScale(1 - GIVE * press, 1 - GIVE * press, 1))
      .multiply(new Matrix4().makeTranslation(0, placement.y, 0)),
  );
  group.matrixWorldNeedsUpdate = true;
}

// Your half's box once it's free and lying flat.
const keptBox = (keep: Kept) => ({
  left: KEPT_BOX.left + keep.x - KEPT_MIDDLE,
  right: KEPT_BOX.right + keep.x - KEPT_MIDDLE,
  top: KEPT_BOX.top + keep.y,
  bottom: KEPT_BOX.bottom + keep.y,
});

// The Dock's genie, into a point below: first the bottom pinches, the
// sides curving down into a funnel to the point, then the sheet pours down
// through it, faster and faster, the bottom going first.
const GENIE_PINCH = 0.45;
const GENIE_POUR = 0.3;
function genie(
  at: Point,
  box: { left: number; right: number; top: number; bottom: number },
  { progress, to }: { progress: number; to: Point },
): Point {
  const pinch = easeInOut(span(progress, 0, GENIE_PINCH));
  const pour = span(progress, GENIE_POUR, 1) ** 2;
  const fall = to.y - box.top;
  const y = Math.min(to.y, at.y + pour * fall);
  const funnel = (1 - Math.cos(Math.PI * clamp((y - box.top) / fall))) / 2;
  const narrow = funnel * pinch;
  const left = lerp(box.left, to.x, narrow);
  const right = lerp(box.right, to.x, narrow);
  return {
    x: lerp(left, right, (at.x - box.left) / (box.right - box.left)),
    y,
  };
}
