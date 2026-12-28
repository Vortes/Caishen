import type { Account } from "./engine";
import { personRole } from "./person-role";

export const normalizePersonName = (name: string) =>
  name.trim().replace(/\s+/g, " ");

export const personKey = (name: string) =>
  normalizePersonName(name).toLowerCase();

/** The person whose name is a payee's, when exactly one is. */
export function personNamed(
  accounts: Account[],
  name: string,
): Account | undefined {
  const named = accounts.filter(
    (account) =>
      personRole(account) === "person" &&
      personKey(account.name) === personKey(name),
  );
  return named.length === 1 ? named[0] : undefined;
}
