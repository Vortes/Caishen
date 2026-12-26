import { isBankConnectionTerminal } from "./bank-connection-lifecycle";

/** The ranked account identity rules shared by Link, refresh, setup, and recovery (ADR 0009). */
export type BankAccountIdentity = {
  accountId: string;
  persistentAccountId?: string;
  name: string | null;
  mask: string | null;
  /** Undefined or null when the source did not report the type (older Link clients). */
  type?: string | null;
  /** Undefined when the source did not report it; null when Plaid has none. */
  subtype?: string | null;
};

/** A stored account the incoming one may be, as the ladder needs to see it. */
export type BankAccountCandidate<T extends BankAccountIdentity> = {
  account: T;
  /** Of the connection that holds the stored account. */
  institutionId: string | null;
  /** The stored account is on the connection that reported the incoming one. */
  sameConnection: boolean;
  /** The stored account's Plaid id is absent from the current response. */
  absent: boolean;
};

export type BankAccountResolution<T> =
  | { rung: 1; existing: T }
  | { rung: 2; existing: T }
  | { rung: 3; candidate: T }
  | {
      rung: 4;
      reason: "ambiguous" | "unknown" | "no-match";
      /** The stored accounts to ask the user about, masks shown. */
      candidates: T[];
    };

// Rung 3's field comparison. Type and subtype decide first because a
// different kind of account is different whatever its label; a missing mask,
// name, or type leaves the question open rather than answering it.
function compareFields(
  incoming: BankAccountIdentity,
  stored: BankAccountIdentity,
): "same" | "unknown" | "different" {
  const typeKnown =
    incoming.type != null &&
    incoming.type !== "unknown" &&
    stored.type != null &&
    stored.type !== "unknown" &&
    incoming.subtype !== undefined &&
    stored.subtype !== undefined;
  if (
    typeKnown &&
    (incoming.type !== stored.type || incoming.subtype !== stored.subtype)
  )
    return "different";
  const mask = incoming.mask?.trim();
  const storedMask = stored.mask?.trim();
  if (!mask || !storedMask) return "unknown";
  if (mask !== storedMask) return "different";
  const name = incoming.name?.trim().toLowerCase();
  return typeKnown && name && name === stored.name?.trim().toLowerCase()
    ? "same"
    : "unknown";
}

function resolveByFields<T extends BankAccountIdentity>(
  incoming: BankAccountIdentity,
  candidates: readonly T[],
): Extract<BankAccountResolution<T>, { rung: 3 | 4 }> {
  const exact: T[] = [];
  const unknown: T[] = [];
  for (const account of candidates) {
    const comparison = compareFields(incoming, account);
    if (comparison === "same") exact.push(account);
    else if (comparison === "unknown") unknown.push(account);
  }
  if (exact.length > 1)
    return { rung: 4, reason: "ambiguous", candidates: exact };
  if (exact[0]) return { rung: 3, candidate: exact[0] };
  if (unknown.length)
    return { rung: 4, reason: "unknown", candidates: unknown };
  return { rung: 4, reason: "no-match", candidates: [] };
}

export function resolveBankAccountIdentity<T extends BankAccountIdentity>(
  incoming: BankAccountIdentity,
  context: {
    /** The institution that reported the incoming account. */
    institutionId: string | null;
    /** Every account in the current response, the incoming one included. */
    reported: readonly BankAccountIdentity[];
    candidates: readonly BankAccountCandidate<T>[];
  },
): BankAccountResolution<T> {
  const byId = context.candidates.find(
    ({ account, sameConnection }) =>
      sameConnection && account.accountId === incoming.accountId,
  );
  if (byId) return { rung: 1, existing: byId.account };
  if (incoming.persistentAccountId) {
    const storedIds = new Set(
      context.candidates.map(({ account }) => account.accountId),
    );
    const superseded = context.candidates.filter(
      ({ account, sameConnection, absent }) =>
        sameConnection &&
        absent &&
        account.persistentAccountId === incoming.persistentAccountId,
    );
    const arrived = context.reported.filter(
      (account) =>
        !storedIds.has(account.accountId) &&
        account.persistentAccountId === incoming.persistentAccountId,
    );
    if (superseded.length === 1 && arrived.length === 1)
      return { rung: 2, existing: superseded[0]!.account };
  }
  const comparable = context.candidates.flatMap(
    ({ account, institutionId, absent }) =>
      context.institutionId && institutionId === context.institutionId && absent
        ? [account]
        : [],
  );
  return resolveByFields(incoming, comparable);
}

/** Compare Link metadata before exchange; incomplete or ambiguous evidence remains unknown. */
export function bankLinkVerdict(
  reported: readonly BankAccountIdentity[],
  institutionId: string,
  connection: {
    institutionId: string | null;
    accounts: readonly BankAccountIdentity[];
  },
): { verdict: "none" | "some" | "all" | "unknown" } {
  if (!connection.accounts.length) return { verdict: "unknown" };
  const reportedIds = new Set(reported.map((account) => account.accountId));
  const candidates = connection.accounts.map((account) => {
    const present = reportedIds.has(account.accountId);
    return {
      account,
      institutionId: connection.institutionId,
      sameConnection: present,
      absent: !present,
    };
  });
  let connected = 0;
  let uncertain = false;
  for (const account of reported) {
    const resolution = resolveBankAccountIdentity(account, {
      institutionId,
      reported,
      candidates,
    });
    if (resolution.rung !== 4) connected++;
    else if (resolution.reason !== "no-match") uncertain = true;
  }
  if (connected === reported.length) return { verdict: "all" };
  if (connected) return { verdict: "some" };
  return { verdict: uncertain ? "unknown" : "none" };
}

export function sameBankAccount(
  incoming: BankAccountIdentity,
  existing: BankAccountIdentity,
  institutionId: string | null,
  existingInstitutionId: string | null,
) {
  const resolution = resolveBankAccountIdentity(incoming, {
    institutionId,
    reported: [incoming],
    candidates: [
      {
        account: existing,
        institutionId: existingInstitutionId,
        sameConnection: incoming.accountId === existing.accountId,
        absent: incoming.accountId !== existing.accountId,
      },
    ],
  });
  return resolution.rung !== 4;
}

type BankAccountLinks = {
  institutionId: string | null;
  accounts: BankAccountIdentity[];
  accountMappings: Record<string, { accountId: string }>;
  status?: string;
  disconnectedAt?: string;
  unavailableAccountIds?: string[];
};

export function isBankAccountLive(
  connection: Pick<
    BankAccountLinks,
    "status" | "disconnectedAt" | "unavailableAccountIds" | "accounts"
  >,
  providerId: string,
) {
  return (
    !isBankConnectionTerminal(connection) &&
    !connection.unavailableAccountIds?.includes(providerId) &&
    connection.accounts.some((account) => account.accountId === providerId)
  );
}

/** Missing provider identity requires an explicit budget-account choice. */
export function bankRecoveryCandidates(
  incoming: BankAccountIdentity,
  institutionId: string | null,
  connections: BankAccountLinks[],
  budgetAccountKinds: ReadonlyMap<string, string>,
) {
  const candidates = connections.flatMap((connection) => {
    if (!institutionId || institutionId !== connection.institutionId) return [];
    return Object.entries(connection.accountMappings).flatMap(
      ([providerId, mapping]) => {
        if (isBankAccountLive(connection, providerId)) return [];
        const saved = connection.accounts.find(
          (account) => account.accountId === providerId,
        );
        const kind = incoming.type === "depository" ? "cash" : incoming.type;
        const savedKind = budgetAccountKinds.get(mapping.accountId);
        if (
          (!saved || saved.type === "unknown") &&
          savedKind &&
          savedKind !== kind
        )
          return [];
        return [
          {
            ...(saved ?? { accountId: providerId, name: null, mask: null }),
            budgetAccountId: mapping.accountId,
          },
        ];
      },
    );
  });
  const resolution = resolveByFields(incoming, candidates);
  if (resolution.rung === 3)
    return [{ accountId: resolution.candidate.budgetAccountId, exact: true }];
  return resolution.candidates.map((account) => ({
    accountId: account.budgetAccountId,
    exact: false,
  }));
}
