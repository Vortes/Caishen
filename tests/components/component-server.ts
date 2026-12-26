import { initTRPC, TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson from "superjson";
import { z } from "zod";
import { SyncError } from "~/components/sync/transport";
import { ledgerCommandSchema } from "~/domain/engine";
import { formatTRPCError } from "~/server/api/error-formatter";
import {
  ObservedRevision,
  revisionResponseMeta,
} from "~/server/api/revision-header";
import { pullInputSchema } from "~/server/services/pull";
import { refusal } from "~/server/services/sync-refusal";
import type { RouterInputs, RouterOutputs } from "~/trpc/react";
import { readyOverview } from "./ready-overview";
import type { FakeServer } from "./sync/fake-server";

// The app's tRPC endpoint for component tests: the real error formatting and
// revision header, with procedures answered by the fake server (the real
// engine over rows) and by handlers a test chooses. No database is used.

type BudgetProcedure =
  | "execute"
  | "emailSubscription"
  | "setEmailSubscription"
  | "overview"
  | "resolveImport"
  | "setupBankAccounts"
  | "plaidLinkToken"
  | "plaidLinkReview"
  | "plaidExchange"
  | "plaidReconnect"
  | "plaidLinkExit"
  | "sync"
  | "invitation"
  | "cancelInvitation";

type Procedures<T extends RouterInputs | RouterOutputs> = {
  [Name in BudgetProcedure as `budget.${Name}`]: T["budget"][Name];
} & {
  "sync.pull": T["sync"]["pull"];
  "assistants.list": T["assistants"]["list"];
};

type Inputs = Procedures<RouterInputs>;
type Outputs = Procedures<RouterOutputs>;
type Handler<Path extends keyof Inputs> = (
  input: Inputs[Path],
  server: FakeServer,
) => Outputs[Path] | Promise<Outputs[Path]>;
export type Handlers = { [Path in keyof Inputs]?: Handler<Path> };

const executeInput = z.object({
  command: ledgerCommandSchema,
  baseRevision: z.number().int().nonnegative(),
  clientId: z.string().min(1).max(200),
});

const t = initTRPC
  .context<{ revision: ObservedRevision }>()
  .create({ transformer: superjson, errorFormatter: formatTRPCError });

// The fake server's refusals, as the real server sends them. Signing out
// is no refusal: the server only finds no one signed in.
async function served<T>(answer: () => T | Promise<T>): Promise<T> {
  try {
    return await answer();
  } catch (error) {
    if (error instanceof SyncError)
      throw error.kind === "signedOut"
        ? new TRPCError({ code: "UNAUTHORIZED" })
        : refusal(error.kind, error.message, error.revision);
    throw error;
  }
}

/**
 * A fetch that serves `viewerId`'s requests. `handlers` answer component requests by
 * name ("budget.overview"); budget.execute and sync.pull default to the
 * fake server.
 */
export function componentFetch(
  server: FakeServer,
  viewerId: string,
  handlers: Handlers = {},
): typeof fetch {
  const procedure = t.procedure.use(async ({ ctx, next }) => {
    const result = await next();
    ctx.revision.observe(server.revision);
    return result;
  });
  const answer =
    <Path extends keyof Inputs>(path: Path, fallback?: Handler<Path>) =>
    ({ input }: { input: Inputs[Path] }) => {
      const handler = handlers[path] ?? fallback;
      if (!handler)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Unexpected component request: ${path}`,
        });
      return served(() => handler(input, server));
    };
  // Stubbed budget operations see the typed client's wire input before
  // router defaults are applied, including omitted optional fields.
  const mutation = <
    Name extends Exclude<
      BudgetProcedure,
      "execute" | "overview" | "invitation" | "emailSubscription"
    >,
  >(
    path: `budget.${Name}`,
  ) => {
    const resolve = answer(path);
    return procedure
      .input(z.unknown())
      .mutation(({ input }) =>
        resolve({ input: input as Inputs[typeof path] }),
      );
  };
  const router = t.router({
    assistants: t.router({
      list: procedure.query(answer("assistants.list", () => [])),
    }),
    budget: t.router({
      emailSubscription: procedure
        .input(z.object({ token: z.string() }))
        .query(answer("budget.emailSubscription")),
      setEmailSubscription: mutation("budget.setEmailSubscription"),
      execute: procedure
        .input(executeInput)
        .mutation(
          answer("budget.execute", (input) => server.execute(viewerId, input)),
        ),
      overview: procedure
        .input(z.object({ omitOpeningSnapshots: z.boolean() }).optional())
        .query(answer("budget.overview", () => readyOverview())),
      resolveImport: mutation("budget.resolveImport"),
      setupBankAccounts: mutation("budget.setupBankAccounts"),
      plaidLinkToken: mutation("budget.plaidLinkToken"),
      plaidLinkReview: mutation("budget.plaidLinkReview"),
      plaidExchange: mutation("budget.plaidExchange"),
      plaidReconnect: mutation("budget.plaidReconnect"),
      plaidLinkExit: mutation("budget.plaidLinkExit"),
      sync: mutation("budget.sync"),
      invitation: procedure.query(answer("budget.invitation")),
      cancelInvitation: mutation("budget.cancelInvitation"),
    }),
    sync: t.router({
      pull: procedure
        .input(pullInputSchema)
        .query(answer("sync.pull", (input) => server.pull(viewerId, input))),
    }),
  });
  return async (address, init) =>
    fetchRequestHandler({
      endpoint: "/api/trpc",
      req: new Request(address, init),
      router,
      createContext: () => ({ revision: new ObservedRevision() }),
      responseMeta: revisionResponseMeta,
    });
}
