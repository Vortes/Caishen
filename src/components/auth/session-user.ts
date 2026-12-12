"use client";

import { useAuth, useClerk } from "@clerk/nextjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rememberedUser } from "./remembered-user";

// Who is using Caishen in this browser. Clerk can only say after its script
// has loaded and asked its server, most of a second on a good connection
// and never without one. Until then this is the person Clerk last
// confirmed here, which is whose budget the browser keeps (ADR 0006), so
// their stored rows show at once. Nothing reaches the server on a
// remembered identity: the API client waits for Clerk to confirm it.

export type SessionUser = {
  /** Null when signed out; undefined while no one is known yet. */
  userId: string | null | undefined;
  /** Clerk says so now. False while the person is only remembered. */
  confirmed: boolean;
};

export function useSessionUser(): SessionUser {
  const { isLoaded, userId } = useAuth();
  // Read once: after this, only Clerk changes who is signed in.
  const [last] = useState(rememberedUser);
  return useMemo(
    () =>
      isLoaded
        ? { userId: userId ?? null, confirmed: true }
        : { userId: last, confirmed: false },
    [isLoaded, userId, last],
  );
}

/**
 * Resolves once Clerk confirms `userId` is signed in. Rejects when Clerk
 * loads with anyone else or no one, or can't load at all; a caller that
 * retries asks again.
 */
export type ConfirmSignIn = (userId: string) => Promise<void>;

/** Stays the same function for as long as the component is mounted. */
export function useConfirmSignIn(): ConfirmSignIn {
  const clerk = useClerk();
  const current = useRef(clerk);
  useEffect(() => {
    current.current = clerk;
  }, [clerk]);
  return useCallback(
    (userId) =>
      new Promise<void>((resolve, reject) => {
        const clerk = current.current;
        const settle = (status: typeof clerk.status) => {
          if (status === "loading") return;
          clerk.off("status", settle);
          if (status === "error")
            reject(
              new Error("Clerk couldn't load to confirm who is signed in"),
            );
          else if (clerk.user?.id === userId) resolve();
          else reject(new Error("Someone else, or no one, is signed in"));
        };
        if (clerk.status === "loading") clerk.on("status", settle);
        else settle(clerk.status);
      }),
    [],
  );
}
