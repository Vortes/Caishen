"use client";

import { QueryClientProvider } from "@tanstack/react-query";
import { createTRPCReact } from "@trpc/react-query";
import { type inferRouterInputs, type inferRouterOutputs } from "@trpc/server";
import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";

import { type AppRouter } from "~/server/api/root";
import { rememberUser } from "~/components/auth/remembered-user";
import {
  useSessionUser,
  useConfirmSignIn,
} from "~/components/auth/session-user";
import { deleteStoredBudgets } from "~/components/sync/indexed-db";
import { documentBudget } from "~/components/sync/startup";
import { appLinks } from "./links";
import { createQueryClient } from "./query-client";

export const api = createTRPCReact<AppRouter>();

export type RouterInputs = inferRouterInputs<AppRouter>;

export type RouterOutputs = inferRouterOutputs<AppRouter>;

export function ClearBudgetOnSignOut() {
  const { isLoaded, userId } = useAuth();
  // However the user signed out, the budget this browser kept goes too.
  useEffect(() => {
    if (!isLoaded) return;
    rememberUser(userId ?? null);
    if (!userId) void deleteStoredBudgets();
  }, [isLoaded, userId]);
  return null;
}

export function TRPCReactProvider(props: { children: React.ReactNode }) {
  const { userId, confirmed } = useSessionUser();
  return (
    <IdentityTRPCProvider
      key={userId ?? "signed-out"}
      userId={userId}
      confirmed={confirmed}
    >
      {props.children}
    </IdentityTRPCProvider>
  );
}

function IdentityTRPCProvider(props: {
  userId: string | null | undefined;
  confirmed: boolean;
  children: React.ReactNode;
}) {
  const [queryClient] = useState(createQueryClient);
  const confirmSignIn = useConfirmSignIn();
  const { userId } = props;

  const [trpcClient] = useState(() =>
    api.createClient({
      links: appLinks({
        url: getBaseUrl() + "/api/trpc",
        userId,
        ready:
          !props.confirmed && userId ? () => confirmSignIn(userId) : undefined,
        startup: documentBudget(),
      }),
    }),
  );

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
