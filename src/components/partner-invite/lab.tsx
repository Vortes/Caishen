"use client";

import { useState } from "react";
import { useMediaQuery } from "~/components/shared/use-media-query";
import { Button } from "~/components/ui/button";
import { inviteConfig } from "./config";
import { signature } from "./ink";
import { INVITE, type Invitation } from "./print";
import { Scene, SoundToggle } from "./scene";
import type { SkyTime } from "./sky";
import { useSound } from "./use-sound";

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
  const { sound, ...toggle } = useSound(!over);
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
          <div>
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
      {!over && <SoundToggle {...toggle} />}
    </>
  );
}
