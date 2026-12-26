import { useId, useState, type CSSProperties } from "react";
import { Button } from "~/components/ui/button";
import { CardFace } from "./card-face";
import { palette } from "./config";
import { CARD, LANDING, type View } from "./geometry";
import { INVITE, type Invitation } from "./print";
import type { Sound } from "./sound";
import { usePen } from "./use-pen";
import styles from "./lab.module.css";

const PEN_AREA = INVITE.pen.to;
const MERGE_WARNING = [
  "Signing merges",
  "your budget into",
  "their household.",
];

export function useSigning({
  invitation,
  sound,
  onSign,
  onSigned,
}: {
  invitation: Invitation;
  sound: Sound | null;
  onSign?: () => Promise<boolean>;
  onSigned: () => void;
}) {
  const pen = usePen(sound);
  const warningId = useId();
  const [signing, setSigning] = useState(false);
  const sign = async () => {
    pen.finish();
    setSigning(true);
    if (onSign && !(await onSign())) return setSigning(false);
    onSigned();
  };

  return {
    svg: pen.svg,
    toCard: pen.toCard,
    strokes: pen.strokes,
    warningId: onSign ? warningId : undefined,
    card: (
      <g transform={`translate(${LANDING.x} ${LANDING.y})`}>
        {onSign && <desc id={warningId}>{MERGE_WARNING.join(" ")}</desc>}
        <CardFace
          invitation={invitation}
          strokes={pen.strokes}
          hint={pen.strokes.length === 0}
        />
        {onSign &&
          MERGE_WARNING.map((line, index) => (
            <text
              key={line}
              x={INVITE.rule.to.x1}
              y={INVITE.name.y + index * INVITE.sentence.leading}
              className={styles.cardSentence}
              fill={palette.printed}
            >
              {line}
            </text>
          ))}
        <rect
          className={styles.signZone}
          x={PEN_AREA.x}
          y={PEN_AREA.y}
          width={PEN_AREA.width}
          height={PEN_AREA.height}
          fill="transparent"
          {...(signing ? {} : pen.handlers)}
        />
      </g>
    ),
    actions: {
      signing,
      onUndo: pen.undo,
      onClear: pen.clear,
      onSign: () => void sign(),
    },
  };
}

// Undo, Clear, and Sign, hung under the card's bottom right corner on a
// stage of this size, seen at this fit.
export function SignActions({
  stage,
  fit,
  signing,
  onUndo,
  onClear,
  onSign,
}: {
  stage: { width: number };
  fit: { scale: number; view: View };
  signing: boolean;
  onUndo: () => void;
  onClear: () => void;
  onSign: () => void;
}) {
  const { scale, view } = fit;
  const top = (LANDING.y + CARD.height / 2 - view.y) * scale;
  const right = stage.width - (LANDING.x + CARD.width / 2 - view.x) * scale;
  return (
    <div
      className={styles.signActions}
      style={
        {
          "--card-bottom": `${top}px`,
          "--card-right": `${right}px`,
        } as CSSProperties
      }
    >
      <div className={styles.signEdits}>
        <Button disabled={signing} onClick={onUndo}>
          Undo
        </Button>
        <Button disabled={signing} onClick={onClear}>
          Clear
        </Button>
      </div>
      <Button variant="primary" disabled={signing} onClick={onSign}>
        {signing ? "Signing…" : "Sign"}
      </Button>
    </div>
  );
}
