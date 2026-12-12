import type { Account } from "./engine";
import { personRole } from "./person-role";

/** How two spellings of one person's name compare. */
export const personKey = (name: string) =>
  name.trim().replace(/\s+/g, " ").toLowerCase();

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
