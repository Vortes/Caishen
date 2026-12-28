import { markPullResult } from "~/server/api/pull-output";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { pull, pullInputSchema } from "~/server/services/pull";

// The browser's sync layer (ADR 0006). budget.execute runs its commands.
export const syncRouter = createTRPCRouter({
  pull: protectedProcedure
    .input(pullInputSchema)
    .query(async ({ ctx, input }) => {
      const page = await pull(ctx.db, ctx.userId, input, ctx.revision.observe);
      // Only opt in full downloads. Incremental pulls also acknowledge saves.
      return input.since === null ? markPullResult(page) : page;
    }),
});
