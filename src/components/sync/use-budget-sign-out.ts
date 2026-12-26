"use client";

import { useClerk } from "@clerk/nextjs";
import { deleteStoredBudgets } from "./indexed-db";

export function useBudgetSignOut(
  onFailure: (message: string) => void,
  redirectUrl = "/",
) {
  const clerk = useClerk();
  return async () => {
    try {
      await deleteStoredBudgets();
    } catch (error) {
      console.error("Couldn’t clear local budgets before signing out", error);
    }
    try {
      await clerk.signOut({ redirectUrl });
    } catch {
      onFailure("Couldn’t sign out. Try again.");
    }
  };
}
