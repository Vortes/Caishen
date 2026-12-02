import { createCallerFactory, createTRPCRouter } from "~/server/api/trpc";
import { budgetRouter } from "~/server/api/routers/budget";
import { syncRouter } from "~/server/api/routers/sync";
import { assistantsRouter } from "~/server/api/routers/assistants";

export const appRouter = createTRPCRouter({
  budget: budgetRouter,
  sync: syncRouter,
  assistants: assistantsRouter,
});

export type AppRouter = typeof appRouter;

export const createCaller = createCallerFactory(appRouter);
