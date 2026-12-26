import { withBankAccountSuccessors } from "~/server/services/bank-account-rows";
import { bankAccountRowsSelection } from "~/server/services/bank-account-rows";
import {
  openPartnerInvitation,
  cancelPartnerInvitation,
  readSentInvitation,
  resendPartnerInvitation,
  sendPartnerInvitation,
  signatureSchema,
  washiSchema,
} from "~/server/services/partner-invites";
import {
  readEmailSubscription,
  setEmailSubscription,
} from "~/server/services/email-preferences";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { plaidLinkMetadataSchema } from "~/lib/plaid-link-metadata";
import {
  commandSchema,
  ledgerCommandSchema,
  projectBook,
} from "~/domain/engine";
import { ledgerMembers } from "~/domain/shared-ledger";
import { personalSpendingEntries } from "~/domain/spending";
import { budgetDay } from "~/domain/user-command";
import {
  createTRPCRouter,
  publicProcedure,
  protectedProcedure,
  submittedInputProcedure,
} from "~/server/api/trpc";
import { integrationStatus } from "~/server/integrations/status";
import { domainError } from "~/server/services/safety";
import { cancelScheduledDailyReviews } from "~/server/services/daily-delivery";
import {
  disconnectPartner,
  joinByInvitation,
  onboard,
  onboardByInvitation,
  setOnboardingCategories,
} from "~/server/services/household-operations";
import {
  executeCommand,
  openHousehold,
  type Database,
  type RevisionObserver,
} from "~/server/services/household";
import { budgetMaintenance } from "~/server/services/stored-data";
import { readImportStates } from "~/server/services/bank-import-rows";
import { readHouseholdRevision } from "~/server/storage/rows";
import {
  migrateBankAccounts,
  bankInboxItems,
  bankConnectionView,
  readBankConnection,
  exchangeBankToken,
  reviewBankLink,
  linkBankToken,
  syncBanks,
  resolveImport,
  reconnectBank,
  disconnectBank,
  setupBankAccounts,
  bankLinkExitSchema,
  recordBankLinkExit,
} from "~/server/services/banks";
import {
  type BankMapping,
  setupBankAccountsSchema,
} from "~/server/services/bank-account-setup";

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const revision = z.number().int().nonnegative();
// The command as the client sent it, which identifies a retried operation.
const submittedCommand = z.object({ command: z.unknown() });
function currentMonth(zone: string) {
  return budgetDay(zone).slice(0, 7);
}
// A user's bank connections as the app reads them with their imports.
const savedBankConnections = async (db: Database, userId: string) => {
  const read = () =>
    db.bankConnection.findMany({
      where: { clerkUserId: userId },
      select: {
        id: true,
        clerkUserId: true,
        itemId: true,
        lastSyncedAt: true,
        lastAttemptAt: true,
        error: true,
        accountMappings: true,
        unavailableAccountIds: true,
        status: true,
        consentExpiresAt: true,
        lastSuccessfulUpdateAt: true,
        lastFailedUpdateAt: true,
        newAccountsAvailable: true,
        imports: true,
        bankAccounts: bankAccountRowsSelection,
      },
    });
  let connections = await read();
  // Only connections without provider rows can still need the legacy copy.
  if (connections.some((connection) => !connection.bankAccounts.length)) {
    await migrateBankAccounts(db, userId, { reportUnreadable: false });
    connections = await read();
  }
  return withBankAccountSuccessors(db, Promise.resolve(connections));
};

// The partner's first name from their profile, which names the partner
// account in the shell, and their photo, which marks what they fronted.
async function partnerProfile(
  db: Database,
  workspaceId: string,
  userId: string,
) {
  const partner = await db.user.findFirst({
    where: {
      clerkUserId: { not: userId },
      memberships: { some: { workspaceId } },
    },
    select: { firstName: true, imageUrl: true },
  });
  const name = partner?.firstName?.trim();
  return {
    partnerFirstName: name === "" ? null : (name ?? null),
    partnerImageUrl: partner?.imageUrl ?? null,
  };
}

// Partner details only depend on the household. Fetch them while the
// independent bank read is still in progress.
async function openOverview(
  db: Database,
  userId: string,
  observe: RevisionObserver,
) {
  const opening = openHousehold(db, userId, observe);
  const [opened, connections, partner] = await Promise.all([
    opening,
    savedBankConnections(db, userId),
    opening.then((budget) => {
      if (budget?.ledger.status !== "ready") return null;
      const members = ledgerMembers(budget.ledger.state);
      if (members.length === 1 && members[0]?.userId === userId)
        return { partnerFirstName: null, partnerImageUrl: null };
      return partnerProfile(db, budget.household.workspaceId, userId);
    }),
  ]);
  const services = integrationStatus(process.env);
  const revision = opened?.household.revision ?? 0;
  if (!partner || opened?.ledger.status !== "ready")
    return {
      revision,
      ledger: null,
      overview: {
        status: opened ? ("maintenance" as const) : ("new" as const),
        services,
        connections: [],
        imports: [],
      },
    };
  const imports = readImportStates(opened.household.rows, userId);
  const banks = connections.map((connection) =>
    readBankConnection(connection, imports),
  );
  return {
    revision,
    ledger: opened.ledger,
    overview: {
      status: "ready" as const,
      services,
      connections: banks.map(bankConnectionView),
      imports: bankInboxItems(banks, opened.ledger.budget),
      ...partner,
    },
  };
}

// The inbox needs the full snapshots to identify activity already covered
// by the Starting Balance. Only trim the response after openOverview.
function withoutOpeningSnapshots(
  mappings: Record<string, BankMapping>,
): Record<string, BankMapping> {
  return Object.fromEntries(
    Object.entries(mappings).map(([id, { openingSnapshot: _, ...mapping }]) => [
      id,
      mapping,
    ]),
  );
}

export const budgetRouter = createTRPCRouter({
  emailSubscription: publicProcedure
    .input(z.object({ token: z.string().max(2048) }))
    .query(({ ctx, input }) => readEmailSubscription(ctx.db, input.token)),
  setEmailSubscription: publicProcedure
    .input(z.object({ token: z.string().max(2048), enabled: z.boolean() }))
    .mutation(({ ctx, input }) =>
      setEmailSubscription(ctx.db, input.token, input.enabled),
    ),
  // What the app shell shows beside the rows it syncs (ADR 0006): whether
  // the budget can be read, and the bank connections with their inbox.
  overview: protectedProcedure
    .input(z.object({ omitOpeningSnapshots: z.boolean() }).optional())
    .query(async ({ ctx, input }) => {
      const { overview } = await openOverview(
        ctx.db,
        ctx.userId,
        ctx.revision.observe,
      );
      if (input?.omitOpeningSnapshots) {
        for (const connection of overview.connections)
          connection.accountMappings = withoutOpeningSnapshots(
            connection.accountMappings,
          );
      }
      return overview;
    }),

  state: protectedProcedure
    .input(z.object({ month }))
    .query(async ({ ctx, input }) => {
      const budget = await openOverview(
        ctx.db,
        ctx.userId,
        ctx.revision.observe,
      );
      if (budget.ledger === null)
        return {
          status: budget.overview.status,
          services: budget.overview.services,
          connections: [],
          imports: [],
          revision: budget.revision,
          view: null,
        };
      const { overview, ledger, revision } = budget;
      try {
        return {
          status: overview.status,
          services: overview.services,
          connections: overview.connections,
          imports: overview.imports,
          partnerFirstName: overview.partnerFirstName,
          partnerImageUrl: overview.partnerImageUrl,
          revision,
          view: projectBook(
            ledger.state,
            ctx.userId,
            input.month,
            currentMonth(ledger.budget.settings.timezone),
          ),
        };
      } catch (error) {
        domainError(error);
      }
    }),

  // Every month of personal spending, for reports that filter and group it
  // on the client.
  spending: protectedProcedure.query(async ({ ctx }) => {
    const opened = await openHousehold(
      ctx.db,
      ctx.userId,
      ctx.revision.observe,
    );
    if (!opened) return { entries: [] };
    if (opened.ledger.status !== "ready") throw budgetMaintenance();
    try {
      return {
        entries: personalSpendingEntries(opened.ledger.state, ctx.userId),
      };
    } catch (error) {
      domainError(error);
    }
  }),

  onboard: submittedInputProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(120),
        month,
        timezone: z.string().max(100),
        emailEnabled: z.boolean().optional(),
        // The invitation a newcomer signed: their budget joins its sender's.
        invitation: z.string().min(1).max(100).optional(),
      }),
    )
    .mutation(({ ctx, input: { invitation, ...input } }) =>
      invitation
        ? onboardByInvitation(
            ctx.db,
            ctx.userId,
            input,
            invitation,
            ctx.revision.observe,
          )
        : onboard(ctx.db, ctx.userId, input, ctx.revision.observe),
    ),

  setupCategories: protectedProcedure
    .input(
      z.object({
        operationId: z.string().min(1).max(200),
        expectedRevision: revision,
        categories: z
          .array(
            z.object({
              categoryId: z.string().startsWith("setup:").max(200),
              name: z.string().trim().min(1).max(120),
              group: z.string().max(120),
            }),
          )
          .max(500),
      }),
    )
    .mutation(({ ctx, input }) =>
      setOnboardingCategories(ctx.db, ctx.userId, input, ctx.revision.observe),
    ),

  execute: submittedInputProcedure
    .input(
      z.object({
        command: ledgerCommandSchema,
        baseRevision: revision,
        clientId: z.string().min(1).max(200),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { command: submitted } = submittedCommand.parse(ctx.submittedInput);
      const result = await executeCommand(
        ctx.db,
        ctx.userId,
        {
          command: input.command,
          submitted,
          baseRevision: input.baseRevision,
        },
        ctx.revision.observe,
      );
      let emailDisabled =
        input.command.type === "settings.update" &&
        input.command.emailEnabled === false;
      if (input.command.type === "revert") {
        const opened = await openHousehold(ctx.db, ctx.userId);
        emailDisabled =
          opened?.ledger.status === "ready" &&
          !opened.ledger.budget.settings.emailEnabled;
      }
      if (emailDisabled) {
        try {
          await cancelScheduledDailyReviews(ctx.db, ctx.userId);
        } catch {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message:
              "Your settings were saved, but queued email could not be canceled. Try saving again.",
          });
        }
      }
      return result;
    }),

  invitation: protectedProcedure.query(({ ctx }) =>
    readSentInvitation(ctx.db, ctx.userId),
  ),
  sendInvitation: protectedProcedure
    .input(
      z.object({
        email: z.string().max(400),
        washi: washiSchema,
        signature: signatureSchema,
      }),
    )
    .mutation(({ ctx, input }) =>
      sendPartnerInvitation(ctx.db, ctx.userId, input, ctx.outbox),
    ),
  resendInvitation: protectedProcedure.mutation(({ ctx }) =>
    resendPartnerInvitation(ctx.db, ctx.userId, ctx.outbox),
  ),
  cancelInvitation: protectedProcedure.mutation(({ ctx }) =>
    cancelPartnerInvitation(ctx.db, ctx.userId),
  ),
  openInvitation: publicProcedure
    .input(z.object({ token: z.string().min(1).max(200) }))
    .query(({ ctx, input }) =>
      openPartnerInvitation(ctx.db, ctx.userId, input.token),
    ),
  joinInvitation: protectedProcedure
    .input(z.object({ id: z.string().min(1).max(100) }))
    .mutation(({ ctx, input }) =>
      joinByInvitation(ctx.db, ctx.userId, input.id, ctx.revision.observe),
    ),
  // Either partner ends the partnership alone, after a confirmation.
  disconnect: protectedProcedure.mutation(({ ctx }) =>
    disconnectPartner(ctx.db, ctx.userId, { observe: ctx.revision.observe }),
  ),

  plaidLinkToken: protectedProcedure
    .input(
      z
        .object({ connectionId: z.string().min(1).max(256).optional() })
        .optional(),
    )
    .mutation(({ ctx, input }) =>
      linkBankToken(ctx.db, ctx.userId, input?.connectionId),
    ),
  plaidLinkReview: protectedProcedure
    .input(
      z.object({
        metadata: plaidLinkMetadataSchema,
        recordCompletion: z.boolean().default(true),
      }),
    )
    .mutation(({ ctx, input }) =>
      reviewBankLink(
        ctx.db,
        ctx.userId,
        input.metadata,
        input.recordCompletion,
      ),
    ),
  plaidExchange: protectedProcedure
    .input(
      z.object({
        publicToken: z.string().min(1).max(2048),
        metadata: plaidLinkMetadataSchema,
        reviewId: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      exchangeBankToken(
        ctx.db,
        ctx.userId,
        input.publicToken,
        input.metadata,
        input.reviewId,
      ),
    ),
  plaidLinkExit: protectedProcedure
    .input(bankLinkExitSchema)
    .mutation(({ ctx, input }) =>
      recordBankLinkExit(ctx.db, ctx.userId, input),
    ),
  plaidReconnect: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1).max(256),
        metadata: plaidLinkMetadataSchema.optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      reconnectBank(ctx.db, ctx.userId, input.connectionId, input.metadata),
    ),
  disconnectBank: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1).max(256),
        operationId: z.string().uuid(),
        expectedRevision: revision,
      }),
    )
    .mutation(({ ctx, input }) => disconnectBank(ctx.db, ctx.userId, input)),
  setupBankAccounts: submittedInputProcedure
    .input(setupBankAccountsSchema)
    .mutation(({ ctx, input }) =>
      setupBankAccounts(ctx.db, ctx.userId, input, ctx.submittedInput),
    ),
  sync: protectedProcedure.mutation(async ({ ctx }) => {
    const { imported, updated, outcomes } = await syncBanks(ctx.db, ctx.userId);
    const household = await readHouseholdRevision(ctx.db, ctx.userId);
    if (household) ctx.revision.observe(household.revision);
    // Every connection had its turn; the member hears about the first that
    // did not update, and the Banks panel shows the rest.
    for (const outcome of outcomes)
      if (outcome.kind === "failed" || outcome.kind === "deferred")
        throw outcome.error;
    // Each connection's update is its own operation: the browser pulls.
    return {
      imported,
      updated,
      revision: household?.revision ?? 0,
      changeSet: null,
      rebased: false as const,
    };
  }),
  resolveImport: submittedInputProcedure
    .input(
      z.object({
        connectionId: z.string(),
        logicalId: z.string(),
        expectedFingerprint: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        command: commandSchema.optional(),
        review: z.enum(["approve", "enter", "unmatch"]).optional(),
        operationId: z.string().optional(),
        decidedAt: z.string().datetime().optional(),
        existingTransactionId: z.string().optional(),
        expectedRevision: revision,
        ignore: z.boolean().default(false),
      }),
    )
    .mutation(({ ctx, input }) =>
      resolveImport(ctx.db, ctx.userId, {
        ...input,
        submittedCommand: submittedCommand.parse(ctx.submittedInput).command,
      }),
    ),
});
