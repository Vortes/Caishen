"use client";

import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCReact } from "@trpc/react-query";
import { type inferRouterInputs, type inferRouterOutputs } from "@trpc/server";
import { useEffect, useState } from "react";

import { type AppRouter } from "~/server/api/root";
import { rememberUser } from "~/components/auth/remembered-user";
import {
  useConfirmSignIn,
  useSessionUser,
} from "~/components/auth/session-user";
import { deleteStoredBudgets } from "~/components/sync/indexed-db";
import { appLinks } from "./links";
import { createQueryClient } from "./query-client";

export const api = createTRPCReact<AppRouter>();

export type RouterInputs = inferRouterInputs<AppRouter>;

export type RouterOutputs = inferRouterOutputs<AppRouter>;

export function TRPCReactProvider(props: { children: React.ReactNode }) {
  const { userId, confirmed } = useSessionUser();
  // However the user signed out, the budget this browser kept goes too,
  // and the next visit opens on whoever Clerk confirmed last.
  useEffect(() => {
    if (!confirmed) return;
    rememberUser(userId ?? null);
    if (!userId) void deleteStoredBudgets();
  }, [confirmed, userId]);
  return (
    <IdentityTRPCProvider
      key={userId ?? "signed-out"}
      // Someone remembered from an earlier visit; see useSessionUser.
      unconfirmedUserId={confirmed ? undefined : (userId ?? undefined)}
    >
      {props.children}
    </IdentityTRPCProvider>
  );
}

function IdentityTRPCProvider(props: {
  children: React.ReactNode;
  /** Set when this client starts before Clerk has confirmed its user. */
  unconfirmedUserId?: string;
}) {
  const [queryClient] = useState(createQueryClient);
  const confirmSignIn = useConfirmSignIn();

  const [trpcClient] = useState(() => {
    const userId = props.unconfirmedUserId;
    return api.createClient({
      links: appLinks({
        url: getBaseUrl() + "/api/trpc",
        ready: userId ? () => confirmSignIn(userId) : undefined,
      }),
    });
  });

  return (
    <QueryClientProvider client={queryClient}>
      <api.Provider client={trpcClient} queryClient={queryClient}>
        {props.children}
      </api.Provider>
    </QueryClientProvider>
  );
}

function getBaseUrl() {
  if (typeof window !== "undefined") return window.location.origin;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return `http://localhost:${process.env.PORT ?? 3000}`;
}
