"use client";

import { useAuth, useClerk } from "@clerk/nextjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { documentBudget } from "~/components/sync/startup";

// A remembered viewer lets the client prepare stored rows while Clerk
// loads. Display and sync wait for confirmation. A first download
// started by the static document is authenticated separately by the server.

export type SessionUser = {
  /** Null when signed out; undefined while no one is known yet. */
  userId: string | null | undefined;
  /** Clerk says so now. False while the person is only remembered. */
  confirmed: boolean;
};

export function useSessionUser(): SessionUser {
  const { isLoaded, isSignedIn, userId } = useAuth();
  // Read once: after this, only Clerk changes who is signed in.
  const [last] = useState(() => documentBudget()?.userId);
  return useMemo(
    () =>
      isLoaded
        ? { userId: isSignedIn ? userId : null, confirmed: true }
        : { userId: last, confirmed: false },
    [isLoaded, isSignedIn, userId, last],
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
