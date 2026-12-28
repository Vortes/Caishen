import { auth } from "@clerk/nextjs/server";
import { TRPCError, initTRPC } from "@trpc/server";
import superjson from "superjson";

import { formatTRPCError } from "~/server/api/error-formatter";
import { outputTransformer } from "~/server/api/pull-output";
import { ObservedRevision } from "~/server/api/revision-header";
import { db } from "~/server/db";
import { readHouseholdRevision } from "~/server/storage/rows";
import { ensureLocalUser } from "~/server/users";
import {
  CLIENT_FORMAT_HEADER,
  MINIMUM_CLIENT_FORMAT,
  VIEWER_HEADER,
} from "~/domain/client-format";
import { refusal } from "~/server/services/sync-refusal";
import type { InvitationOutbox } from "~/server/services/partner-invites";

export const createTRPCContext = async (opts: {
  headers: Headers;
  needsRevisionHeader?: boolean;
  // Stands in for Clerk and Resend when an invitation is sent; tests only.
  outbox?: Partial<InvitationOutbox>;
}) => {
  const { userId } = await auth();

  return { db, userId, revision: new ObservedRevision(), ...opts };
};

export { ObservedRevision };

const t = initTRPC.context<typeof createTRPCContext>().create({
  transformer: { input: superjson, output: outputTransformer },
  errorFormatter: formatTRPCError,
});

export const createCallerFactory = t.createCallerFactory;
export const createTRPCRouter = t.router;
export const publicProcedure = t.procedure;
export const protectedProcedure = t.procedure.use(async ({ ctx, next }) => {
  if (!ctx.userId) throw new TRPCError({ code: "UNAUTHORIZED" });

  // The session cookie may have changed since the document was issued.
  // A viewer hint can only reject a request, never authorize it.
  const viewer = ctx.headers.get(VIEWER_HEADER);
  if (viewer !== null && viewer !== ctx.userId)
    throw new TRPCError({ code: "UNAUTHORIZED" });

  const header = ctx.headers.get(CLIENT_FORMAT_HEADER);
  const format =
    header === null ? 1 : /^[1-9]\d*$/.test(header) ? Number(header) : 0;
  if (!Number.isSafeInteger(format) || format < MINIMUM_CLIENT_FORMAT)
    throw refusal("staleClient", "Reload Caishen to get the latest version.");

  const localUser = await ensureLocalUser(ctx.db, ctx.userId);
  if (!localUser.active)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This Caishen account is inactive.",
    });
  const result = await next({ ctx: { userId: ctx.userId } });
  // Fill in the response header even on errors, unless this caller
  // cannot send it or a procedure already observed the revision.
  if (ctx.needsRevisionHeader !== false && ctx.revision.value === undefined) {
    const household = await readHouseholdRevision(ctx.db, ctx.userId).catch(
      () => {
        console.error(
          "Could not read the household revision for the response header.",
        );
        return null;
      },
    );
    if (household) ctx.revision.observe(household.revision);
  }
  return result;
});

/**
 * Keeps the input exactly as the client sent it, before validation fills in
 * defaults, for procedures that identify retried operations by what was
 * submitted.
 */
export const submittedInputProcedure = protectedProcedure.use(
  async ({ getRawInput, next }) =>
    next({ ctx: { submittedInput: await getRawInput() } }),
);
