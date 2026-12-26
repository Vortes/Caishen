"use client";

import { Volume2, VolumeOff } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { IconButton } from "~/components/ui/icon-button";
import { BannerPlane } from "./banner-plane";
import { CardFace } from "./card-face";
import { FlatCard, Reveal, useWebGL } from "./flat-card";
import { inviteConfig } from "./config";
import {
  CARD,
  LANDING,
  SCENE,
  sceneFit,
  type Point,
  type View,
} from "./geometry";
import { freed, intoBottom } from "./keep";
import { clamp, easeInOut, easeOut, span } from "./motion";
import { Filed, type Rect } from "./partner-mark";
import { perf } from "./perf";
import { Plane3D } from "./plane-3d";
import { arrivalFrame, arrivalProgress, arrivalSeconds } from "./plane-motion";
import { firstName } from "~/domain/invitation";
import { INVITE, type Invitation } from "./print";
import {
  arrivalTrack,
  bondTrack,
  curlTrack,
  endingTrack,
  useScore,
} from "./score";
import { SignActions, useSigning } from "./sign-actions";
import { Sky, type SkyTime, type Veil, type Words } from "./sky";
import type { Sound } from "./sound";
import { bonding, ending, timeline } from "./timeline";
import { THEIRS_BOX, type CardFrame } from "./torn-card";
import { useFrame } from "./use-frame";
import { usePeel } from "./use-peel";
import { useSize } from "./use-size";
import styles from "./lab.module.css";

export type Phase =
  // Waiting in the sky, with the line written in cloud, for the tap that
  // throws the plane (and lets sound start).
  "invite" | "arrive" | "sign" | "bond" | "take" | "taking" | "done";

const hh = CARD.height / 2;
// What's in view before the stage has a size.
const WHOLE_SCENE: View = { x: 0, y: 0, ...SCENE };

type SceneProps = {
  invitation: Invitation;
  sky: SkyTime;
  reducedMotion: boolean;
  // Null while sound is off.
  sound: Sound | null;
  // Signing accepts the invitation: the card bonds only once this says it
  // went through. Without it, signing just plays on.
  onSign?: () => Promise<boolean>;
  // What the clouds part onto.
  next?: ReactNode;
  // The clouds have parted all the way onto the onboarding: the invite is
  // over.
  onSettled?: () => void;
};

// The invitation flies in through the sky where the browser can draw it;
// without WebGL, it lies flat, ready to sign.
export function Scene(props: SceneProps) {
  const webgl = useWebGL();
  if (webgl === undefined) return <div className={styles.stage} />;
  return webgl ? <Flight {...props} /> : <FlatCard {...props} />;
}

export function SoundToggle({
  soundOn,
  chooseSound,
}: {
  soundOn: boolean;
  chooseSound: (on: boolean) => void;
}) {
  return (
    <div className={styles.mute}>
      <IconButton
        variant="secondary"
        label={soundOn ? "Mute" : "Unmute"}
        pressed={!soundOn}
        onClick={() => chooseSound(!soundOn)}
      >
        {soundOn ? <Volume2 /> : <VolumeOff />}
      </IconButton>
    </div>
  );
}

// The scene renders when what's on the page changes: a step, a stroke of
// the pen, a pull on the peel, or one of the moments in `stageAt`. All that
// moves in between is drawn on the frame loop from the `...At(now)`
// functions below, by the sky, the 3D card, and the banner plane.
function Flight({
  invitation,
  sky,
  reducedMotion,
  sound,
  onSign,
  next,
  onSettled,
}: SceneProps) {
  const stage = useRef<HTMLDivElement>(null);
  const stageSize = useSize(stage);
  const fit = stageSize ? sceneFit(stageSize.width, stageSize.height) : null;
  const view = fit?.view ?? WHOLE_SCENE;
  const [phase, setPhase] = useState<{ name: Phase; at: number }>(() => ({
    name: "invite",
    at: performance.now(),
  }));
  // The step as last set, ahead of the page catching up with it.
  const latestPhase = useRef(phase);
  const [bondAt, setBondAt] = useState<number | null>(null);
  // A picture of the sender's half, for the Partner mark.
  const [mark, setMark] = useState<string | null>(null);
  useEffect(() => {
    if (mark) return () => URL.revokeObjectURL(mark);
  }, [mark]);

  const go = (name: Phase) => {
    const at = performance.now();
    if (name === "bond") setBondAt(at);
    latestPhase.current = { name, at };
    setPhase(latestPhase.current);
  };

  const { svg, toCard, strokes, card, actions, warningId } = useSigning({
    invitation,
    sound,
    onSign,
    onSigned: () => go("bond"),
  });
  const toHalf = (event: ReactPointerEvent): Point => {
    const at = toCard(event);
    return { x: at.x + inviteConfig.seal.overlap / 2, y: at.y };
  };
  const sender = firstName(invitation.from);
  const peel = usePeel({
    active: phase.name === "take",
    startedAt: phase.at,
    reducedMotion,
    sound,
    toHalf,
    onTaken: () => go("taking"),
  });
  const { thrown, takenAt } = peel;

  // How long the line had been up when the plane was caught, so the
  // banner plane climbs away from where it was.
  const [caughtAfter, setCaughtAfter] = useState(0);
  // Caught: the plane is thrown, and the line blows away as it comes.
  const caught = () => {
    setCaughtAfter((performance.now() - phase.at) / 1000);
    go(reducedMotion ? "sign" : "arrive");
  };
  // Always two lines, so the letters can be big and fat; broken where they
  // fit the stage, so not until it has a size.
  const lines =
    stageSize && stageSize.width < stageSize.height
      ? [`${sender} sent`, "you something..."]
      : [`${sender} sent you`, "something..."];
  // Enter or Space catches it too, unless it's pressing a control.
  useEffect(() => {
    if (phase.name !== "invite") return;
    const press = (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (
        event.target instanceof Element &&
        event.target.closest("button, a, input, textarea, select")
      )
        return;
      event.preventDefault();
      caught();
    };
    document.addEventListener("keydown", press);
    return () => document.removeEventListener("keydown", press);
  });

  // Seconds into this step, since your half came free, and since the
  // clouds started closing.
  const timesAt = (now: number) => {
    const sinceTaken = takenAt === null ? 0 : (now - takenAt) / 1000;
    return {
      elapsed: (now - phase.at) / 1000,
      sinceTaken,
      sinceClouds: sinceTaken - ending.cloudsAt,
    };
  };
  // The bond step tears the card in two, then seals the halves together.
  const tearSeconds = reducedMotion ? 0 : timeline.tear.duration;
  const progressAt = (elapsed: number) => ({
    tear: reducedMotion ? 1 : clamp(elapsed / tearSeconds),
    bond: reducedMotion
      ? 1
      : clamp((elapsed - tearSeconds) / timeline.bond.duration),
  });
  const { gather, partAt, part: partSeconds } = timeline.veil;
  const veilAt = (now: number): Veil => {
    if (takenAt === null) return { cover: 0, open: 0 };
    const { sinceClouds } = timesAt(now);
    return {
      cover: easeInOut(clamp(sinceClouds / gather)),
      open: easeOut(clamp((sinceClouds - partAt) / partSeconds)),
    };
  };
  const wordsAt = (now: number): Words | null => {
    const { elapsed } = timesAt(now);
    const { write } = timeline;
    if (!stageSize) return null;
    if (phase.name === "invite")
      return {
        lines,
        form: reducedMotion ? 1 : easeOut(clamp(elapsed / write.form)),
        scatter: 0,
      };
    if (phase.name === "arrive" && elapsed < write.scatter)
      return { lines, form: 1, scatter: elapsed / write.scatter };
    return null;
  };
  // The mark's plate is gone before the clouds have packed in around it.
  const plateFadeAt = (now: number) =>
    easeInOut(
      clamp(
        (timesAt(now).sinceClouds - timeline.veil.plateAt) /
          timeline.veil.plateFade,
      ),
    );
  // The moments that change what's on the page.
  const stageAt = (now: number) => {
    const { elapsed, sinceTaken } = timesAt(now);
    const ended = phase.name === "taking" || phase.name === "done";
    const { open } = veilAt(now);
    return {
      banner:
        phase.name === "invite" || (phase.name === "arrive" && elapsed < 2),
      // The 3D sheet unfolds over the printed card, which takes over once
      // the sheet lies flat in exactly the same place.
      landed:
        phase.name === "arrive" &&
        arrivalProgress(elapsed).open > timeline.unfold.handoff,
      // The 3D sheet has faded in over the printed card.
      sheetUp:
        phase.name === "bond" &&
        progressAt(elapsed).tear >= timeline.tear.shown,
      // Your half gone, the sender's hands over from 3D to its picture, which
      // shrinks into the mark.
      filing: ended && sinceTaken >= ending.filedAt,
      revealed: phase.name === "done" && (reducedMotion || open > 0),
      // The clouds have parted all the way: nothing moves any more.
      settled: phase.name === "done" && (reducedMotion || open >= 1),
    };
  };
  const moment = stageAt(performance.now());
  const [, setMomentKey] = useState("");
  const momentKey = useRef("");

  // The torn card at a moment, from the tear until the sender's half has been
  // pictured for the mark. Taken, your half comes free and rises to you,
  // then is gone.
  const cardAt = (now: number): CardFrame | null => {
    if (
      phase.name === "invite" ||
      phase.name === "arrive" ||
      phase.name === "sign"
    )
      return null;
    const { elapsed, sinceTaken } = timesAt(now);
    const { filing } = stageAt(now);
    if (filing && mark) return null;
    const progress = progressAt(elapsed);
    const { shimmer, genie } = timeline.keep;
    const free =
      phase.name === "taking" && thrown
        ? freed(thrown, sinceTaken, view, reducedMotion)
        : null;
    const kept = free?.keep ?? null;
    const pouring = kept && sinceTaken >= genie.at;
    const stampedAt = reducedMotion ? bonding.stampDelay : bonding.stampAt;
    return {
      tear: phase.name === "bond" ? progress.tear : 1,
      bond: phase.name === "bond" ? progress.bond : 1,
      sealWet:
        bondAt === null
          ? 0
          : 1 -
            clamp(
              (now - bondAt - stampedAt * 1000) / (inviteConfig.ink.dry * 1000),
            ),
      peels: phase.name === "take" ? peel.peels(now) : free ? [free.peel] : [],
      keep: kept,
      shown: kept && sinceTaken >= ending.gone ? 0 : 1,
      shimmer: kept ? easeInOut(span(sinceTaken, ...shimmer)) || -1 : -1,
      genie: pouring
        ? {
            progress: span(sinceTaken, genie.at, genie.at + genie.seconds),
            to: intoBottom(kept.z, view),
          }
        : null,
      opacity: filing ? 0 : 1,
    };
  };

  // Heard: each step's timeline, played against the time the scene is
  // drawn at.
  const arrival = useMemo(() => arrivalTrack(), []);
  const bondScore = useMemo(() => bondTrack(reducedMotion), [reducedMotion]);
  const curling = useMemo(() => curlTrack(), []);
  const flung = thrown?.velocity ?? 0;
  const parting = useMemo(() => endingTrack(flung), [flung]);
  const play = useScore(sound);
  useEffect(() => sound?.sky(sky === "night"), [sound, sky]);
  useEffect(() => perf?.phase(phase.name), [phase.name]);
  const notified = useRef(false);
  useEffect(() => {
    if (!moment.settled || notified.current) return;
    notified.current = true;
    onSettled?.();
  }, [moment.settled, onSettled]);

  useFrame((now) => {
    // A new step is on its way to the page; wait for it.
    if (latestPhase.current !== phase) return;
    const { elapsed, sinceTaken, sinceClouds } = timesAt(now);
    if (phase.name === "arrive" && elapsed >= arrivalSeconds()) go("sign");
    if (phase.name === "bond" && progressAt(elapsed).bond >= 1) go("take");
    if (phase.name === "taking" && (reducedMotion || sinceClouds >= gather))
      go("done");
    if (phase.name === "arrive") play(arrival, elapsed);
    else if (phase.name === "bond") play(bondScore, elapsed);
    else if (phase.name === "take")
      play(peel.curling ? curling : null, elapsed);
    else if (takenAt !== null) play(parting, sinceTaken);
    else play(null, 0);
    const key = JSON.stringify(stageAt(now));
    if (key !== momentKey.current) {
      momentKey.current = key;
      setMomentKey(key);
    }
  }, !moment.settled);

  // Where the sender's half lies on the table, on screen.
  const theirsRect = (): Rect => {
    const box = stage.current!.getBoundingClientRect();
    const { scale, view } = sceneFit(box.width, box.height);
    return {
      left: box.left + (LANDING.x + THEIRS_BOX.left - view.x) * scale,
      top: box.top + (LANDING.y + THEIRS_BOX.top - view.y) * scale,
      width: (THEIRS_BOX.right - THEIRS_BOX.left) * scale,
      height: (THEIRS_BOX.bottom - THEIRS_BOX.top) * scale,
    };
  };

  let body: React.ReactNode;
  if (phase.name === "arrive") {
    body = moment.landed && (
      <g transform={`translate(${LANDING.x} ${LANDING.y})`}>
        <CardFace invitation={invitation} strokes={strokes} hint />
      </g>
    );
  } else if (phase.name === "sign") {
    body = card;
  } else if (phase.name === "bond" && !moment.sheetUp) {
    // The printed card, until the 3D sheet has faded in over it.
    body = (
      <g transform={`translate(${LANDING.x} ${LANDING.y})`}>
        <CardFace invitation={invitation} strokes={strokes} />
      </g>
    );
  } else if (phase.name === "take") {
    // Only your half can be taken: from the seam to its outer edge.
    body = (
      <rect
        x={LANDING.x - inviteConfig.seal.overlap / 2}
        y={LANDING.y - hh}
        width={CARD.width / 2}
        height={CARD.height}
        fill="transparent"
        className={styles.draggable}
        {...peel.handlers}
      />
    );
  }

  return (
    <div
      ref={stage}
      className={styles.stage}
      data-night={sky === "night" || undefined}
    >
      {moment.revealed && (
        <Reveal delay={timeline.reveal.at * partSeconds}>{next}</Reveal>
      )}
      {!moment.settled && (
        <Sky
          still={reducedMotion}
          time={sky}
          read={(now) => ({ veil: veilAt(now), words: wordsAt(now) })}
          onBreathe={(amount, dt) => {
            if (dt > 0) sound?.breathe(amount / dt);
          }}
        />
      )}
      {stageSize && moment.banner && (
        <BannerPlane
          width={stageSize.width}
          height={stageSize.height}
          times={(now) => {
            const { elapsed } = timesAt(now);
            return phase.name === "invite"
              ? { elapsed, caught: null }
              : { elapsed: caughtAfter, caught: elapsed };
          }}
          still={reducedMotion}
        />
      )}
      <svg
        ref={svg}
        viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
        className={styles.canvas}
        // Gone once the onboarding is up, so it takes the pointer.
        style={phase.name === "done" ? { display: "none" } : undefined}
        role="img"
        aria-describedby={phase.name === "sign" ? warningId : undefined}
        aria-label={
          phase.name === "invite"
            ? `${sender} sent you something`
            : `${invitation.from} ${INVITE.sentence.lines.join(" ")} Partner invite, ${phase.name} step`
        }
      >
        {phase.name === "invite" && (
          // Waiting in the sky: a tap anywhere catches the plane.
          <rect
            {...view}
            fill="transparent"
            onClick={caught}
            className={styles.catch}
          />
        )}
        {body}
      </svg>
      {!moment.settled && (
        <Plane3D
          invitation={invitation}
          night={sky === "night"}
          plane={(now) =>
            phase.name === "arrive" ? arrivalFrame(timesAt(now).elapsed) : null
          }
          card={cardAt}
          strokes={strokes}
          inkAt={bondAt}
          onKeepsake={setMark}
        />
      )}
      {phase.name === "taking" && moment.filing && mark && (
        <Filed
          src={mark}
          from={theirsRect}
          fade={plateFadeAt}
          reducedMotion={reducedMotion}
        />
      )}
      {/* Nothing to undo, clear, or sign until there's ink; the card's own
          "sign here" asks for it first. */}
      {phase.name === "sign" && strokes.length > 0 && stageSize && fit && (
        <SignActions stage={stageSize} fit={fit} {...actions} />
      )}
    </div>
  );
}
