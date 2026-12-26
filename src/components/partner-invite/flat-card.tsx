"use client";

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useBrowserValue } from "~/components/shared/use-browser-value";
import { sceneFit } from "./geometry";
import { INVITE, type Invitation } from "./print";
import { SignActions, useSigning } from "./sign-actions";
import type { SkyTime } from "./sky";
import type { Sound } from "./sound";
import { timeline } from "./timeline";
import { useSize } from "./use-size";
import styles from "./lab.module.css";

export function Reveal({
  delay,
  children,
}: {
  delay: number;
  children: ReactNode;
}) {
  return (
    <div
      className={styles.next}
      style={
        {
          "--arrive-delay": `${delay}s`,
          "--arrive-duration": `${timeline.reveal.duration}s`,
        } as CSSProperties
      }
    >
      {children}
    </div>
  );
}

// Three's renderer requires WebGL 2. The result is undefined on the
// server and while hydrating. Asked once; the test context is let go.
let webgl: boolean | undefined;
const canDrawWebGL = () => {
  if (webgl === undefined) {
    const context = document.createElement("canvas").getContext("webgl2");
    webgl = context !== null;
    context?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return webgl;
};
export const useWebGL = () => useBrowserValue(canDrawWebGL);

// Without WebGL there's no sky to fly through and no sheet to tear: the
// card lies flat on a painted sky, ready for the pen, and signing it goes
// straight on to what the clouds would have parted onto.
export function FlatCard({
  invitation,
  sky,
  sound,
  onSign,
  next,
  onSettled,
}: {
  invitation: Invitation;
  sky: SkyTime;
  sound: Sound | null;
  onSign?: () => Promise<boolean>;
  next?: ReactNode;
  onSettled?: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const stageSize = useSize(stage);
  const fit = stageSize ? sceneFit(stageSize.width, stageSize.height) : null;
  const [signed, setSigned] = useState(false);
  const { svg, strokes, card, actions, warningId } = useSigning({
    invitation,
    sound,
    onSign,
    onSigned: () => {
      setSigned(true);
      onSettled?.();
    },
  });

  if (signed)
    return (
      <div className={styles.stage}>
        <Reveal delay={0}>{next}</Reveal>
      </div>
    );

  return (
    <div
      ref={stage}
      className={`${styles.stage} ${styles.flat}`}
      data-night={sky === "night" || undefined}
    >
      {fit && (
        <svg
          ref={svg}
          viewBox={`${fit.view.x} ${fit.view.y} ${fit.view.width} ${fit.view.height}`}
          className={styles.canvas}
          role="img"
          aria-describedby={warningId}
          aria-label={`${invitation.from} ${INVITE.sentence.lines.join(" ")}`}
        >
          {card}
        </svg>
      )}
      {stageSize && fit && strokes.length > 0 && (
        <SignActions stage={stageSize} fit={fit} {...actions} />
      )}
    </div>
  );
}
