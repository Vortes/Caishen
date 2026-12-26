import { TRPCClientError, type TRPCClient } from "@trpc/client";
import type { AppRouter } from "~/server/api/root";
import { CLIENT_FORMAT } from "~/domain/client-format";
import { isSyncErrorKind } from "~/domain/sync-refusal";
import { SyncError, type SyncTransport } from "./transport";

/**
 * Sent on every pull as `${format}:${build}`. Ship the new reader before
 * raising the server minimum and enabling its writers.
 */
export const clientBuild = `${CLIENT_FORMAT}:${process.env.CAISHEN_BUILD ?? "development"}`;

// The document's early request and the shell query must have identical URLs.
export const browserOverviewInput = { omitOpeningSnapshots: true } as const;

/** Said when the server couldn't read a request at all. */
const UNREADABLE_MESSAGE =
  "Caishen couldn’t read this change, so it wasn’t saved.";
const SIGNED_OUT_MESSAGE = "Sign in to keep saving your changes.";

// Client errors that sending again can still get through: a timeout, too
// many requests, or a request the browser itself abandoned.
const retryable = new Set<unknown>([
  "TIMEOUT",
  "TOO_MANY_REQUESTS",
  "CLIENT_CLOSED_REQUEST",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/**
 * The answer that settles a request, as a SyncError, or null for an unknown
 * outcome (no connection, a timeout, a server error), which is retried.
 */
export function settledSyncError(error: unknown): SyncError | null {
  if (!(error instanceof TRPCClientError)) return null;
  const data: unknown = error.data;
  if (!isRecord(data)) return null;
  const refusal = data.caishen;
  if (isRecord(refusal) && isSyncErrorKind(refusal.kind))
    return new SyncError(
      refusal.kind,
      typeof refusal.message === "string" ? refusal.message : error.message,
      typeof refusal.revision === "number" ? refusal.revision : undefined,
    );
  const code = data.code;
  const status = data.httpStatus;
  if (code === "UNAUTHORIZED")
    return new SyncError("signedOut", SIGNED_OUT_MESSAGE);
  if (code === "FORBIDDEN")
    return new SyncError("signedOut", error.message || SIGNED_OUT_MESSAGE);
  // The server read the request and said no: sending it again gets the
  // same answer. Input it couldn't parse or validate has no message worth
  // showing.
  if (
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    !retryable.has(code)
  )
    return new SyncError(
      "rejected",
      code === "PARSE_ERROR" || data.zodError
        ? UNREADABLE_MESSAGE
        : error.message,
    );
  return null;
}

/**
 * Renews the signed-in session's token, resolving false when no one is
 * signed in any more. Clerk renews tokens in the background, but a tab that
 * slept can still send one that just expired.
 */
export type RenewSession = () => Promise<boolean>;

// An unknown outcome is rethrown as is; the outbox retries it with the same
// operation id, and the server applies it at most once. A request turned
// away for its sign-in is sent once more with a renewed session token
// before syncing stops.
export async function serverOperation<T>(
  request: () => Promise<T>,
  renewSession?: RenewSession,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    const answer = settledSyncError(error);
    if (!renewSession || !answer || !expiredSignIn(error))
      throw answer ?? error;
    // A renewal that fails (Clerk out of reach) is an unknown outcome too.
    if (!(await renewSession())) throw answer;
  }
  try {
    return await request();
  } catch (error) {
    throw settledSyncError(error) ?? error;
  }
}

function expiredSignIn(error: unknown) {
  if (!(error instanceof TRPCClientError)) return false;
  const data: unknown = error.data;
  return isRecord(data) && data.code === "UNAUTHORIZED";
}

export function trpcTransport(
  client: TRPCClient<AppRouter>,
  renewSession?: RenewSession,
): SyncTransport {
  return {
    execute: (input) =>
      serverOperation(() => client.budget.execute.mutate(input), renewSession),
    pull: (input) =>
      serverOperation(() => client.sync.pull.query(input), renewSession),
  };
}
