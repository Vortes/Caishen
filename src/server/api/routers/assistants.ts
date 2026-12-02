import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import {
  assistantAccessSchema,
  listConnectedAssistants,
  setAssistantAccess,
} from "~/server/services/connected-assistants";

// The AI assistants a user signed in to Caishen, for Settings.
export const assistantsRouter = createTRPCRouter({
  list: protectedProcedure.query(({ ctx }) =>
    listConnectedAssistants(ctx.db, ctx.userId),
  ),
  setAccess: protectedProcedure
    .input(
      z.object({
        id: z.string().min(1).max(100),
        access: assistantAccessSchema,
      }),
    )
    .mutation(({ ctx, input }) =>
      setAssistantAccess(ctx.db, ctx.userId, input),
    ),
});
