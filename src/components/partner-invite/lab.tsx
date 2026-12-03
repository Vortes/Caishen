"use client";

import { Volume2, VolumeOff } from "lucide-react";
import { useState } from "react";
import { useMediaQuery } from "~/components/shared/use-media-query";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { inviteConfig } from "./config";
import { signature } from "./ink";
import { INVITE, type Invitation } from "./print";
import { Scene } from "./scene";
import type { SkyTime } from "./sky";
import { useSound } from "./use-sound";
import styles from "./lab.module.css";

// Stand-in invitation for the playground.
const invitation: Invitation = {
  from: "Jordan Lee",
  signature: signature(inviteConfig.seed, "partner", INVITE.signed),
  washi: "indigo",
};

export function PartnerInviteLab({ sky }: { sky: SkyTime }) {
  // The clouds have parted: the invite and its sound are over.
  const [over, setOver] = useState(false);
  const [take, setTake] = useState(0);
  const { sound, soundOn, chooseSound } = useSound(!over);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  return (
    <>
      <Scene
        key={take}
        invitation={invitation}
        sky={sky}
        reducedMotion={reducedMotion}
        sound={sound}
        // The invite page parts onto onboarding; here, onto another go.
        next={
          <div className={styles.replay}>
            <Button
              onClick={() => {
                setOver(false);
                setTake(take + 1);
              }}
            >
              Play again
            </Button>
          </div>
        }
        onSettled={() => setOver(true)}
      />
      {!over && (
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
      )}
    </>
  );
}
