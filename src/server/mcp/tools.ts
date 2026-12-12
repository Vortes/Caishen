import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, type AnyZodObject } from "zod";
import { CLIENT_FORMAT, CLIENT_FORMAT_HEADER } from "~/domain/client-format";
import { commandSchema, ledgerCommandSchema } from "~/domain/engine";
import type { Command, LedgerCommand } from "~/domain/engine";
import { budgetDay } from "~/domain/user-command";
import type { ChangeSet } from "~/domain/rows";
import { createCaller } from "~/server/api/root";
import { ObservedRevision } from "~/server/api/revision-header";
import { db } from "~/server/db";
import type { AssistantAccess } from "~/server/services/connected-assistants";
import { addCounterpartyAccounts } from "~/server/services/household-operations";
import { readHouseholdRevision } from "~/server/storage/rows";

const month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
  .describe("A budget month, YYYY-MM.");
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("A day, YYYY-MM-DD.");

// The engine's commands, with the operation id the server assigns left out.
const withoutId = (schema: AnyZodObject) => schema.omit({ id: true });
const assistantCommandSchema = z.discriminatedUnion(
  "type",
  ledgerCommandSchema.options.map(withoutId) as unknown as [
    AnyZodObject,
    AnyZodObject,
    ...AnyZodObject[],
  ],
);
// Bank activity is recorded only as a transaction.
const recordImportSchema = withoutId(
  commandSchema.options.find(
    (option) => option.shape.type.value === "transaction.upsert",
  )!,
);

const CONVENTIONS = `Amounts are integer cents in US dollars: outflows are negative and inflows positive on account transactions. Days are YYYY-MM-DD and months YYYY-MM. Read ids with the get_ tools; give anything new (a transactionId, categoryId, accountId, lineId) a fresh UUID.`;

// Large or internal parts of the app's projections an assistant never needs.
const OMITTED = new Set([
  "activityEntries",
  "history",
  "snapshots",
  "payments",
  "revision",
  "audit",
]);
function compact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compact);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, item]) => !OMITTED.has(key) && item !== undefined)
      .map(([key, item]) => [key, compact(item)]),
  );
}

function reply(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(compact(value)) }],
  };
}

const CHANGED_ROW_LIMIT = 40;
function changed(operationId: string, result: { changeSet: ChangeSet | null }) {
  const rows = result.changeSet?.after ?? [];
  return {
    operationId,
    undo: `To undo, call change_budget with {"type":"revert","targetOperationId":"${operationId}"}.`,
    changed: rows.slice(0, CHANGED_ROW_LIMIT).map((row) => ({
      table: row.table,
      id: row.id,
      ...(row.deleted ? { deleted: true } : { data: row.data }),
    })),
    ...(rows.length > CHANGED_ROW_LIMIT
      ? { moreChanged: rows.length - CHANGED_ROW_LIMIT }
      : {}),
  };
}

/**
 * The MCP server a connected assistant talks to, for one request. Every tool
 * runs the same procedures the app does, as the signed-in user, so the
 * engine's rules apply to the assistant exactly as to the interface
 * (ADR 0003). An assistant that may only read gets no tools that change
 * anything.
 */
export function createCaishenMcpServer(input: {
  userId: string;
  access: Exclude<AssistantAccess, "none">;
  origin: string;
}) {
  const { userId, access, origin } = input;
  const caller = () =>
    createCaller({
      db,
      userId,
      revision: new ObservedRevision(),
      headers: new Headers({ [CLIENT_FORMAT_HEADER]: String(CLIENT_FORMAT) }),
    });
  const revision = async () =>
    (await readHouseholdRevision(db, userId))?.revision ?? 0;
  // The budget as the app shows it for a month, the current one by default.
  const state = async (requested?: string) => {
    // What the browser's first pull does, since an assistant reads without
    // one: a household stored before people is converted first.
    await addCounterpartyAccounts(db, userId);
    const utcMonth = new Date().toISOString().slice(0, 7);
    const first = await caller().budget.state({ month: requested ?? utcMonth });
    if (requested || first.status !== "ready") return first;
    const current = budgetDay(first.view.budget.settings.timezone).slice(0, 7);
    return current === utcMonth
      ? first
      : caller().budget.state({ month: current });
  };
  const ready = async (requested?: string) => {
    const result = await state(requested);
    if (result.status === "new")
      throw new Error(
        "This Caishen user has no budget yet. Create one with setup_budget.",
      );
    if (result.status !== "ready")
      throw new Error(
        "This budget is under maintenance and can't be read right now.",
      );
    return result.view;
  };

  const server = new McpServer(
    { name: "Caishen", version: "1.0.0" },
    {
      instructions: `Caishen is the user's personal budget: envelope budgeting in the style of YNAB, with a partner ledger shared with their partner. ${CONVENTIONS} Budgeting decisions (assigning money, covering overspending, targets) are the user's: make them only when the user asks.`,
    },
  );
  const read = { readOnlyHint: true, openWorldHint: false } as const;
  const write = {
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  } as const;

  server.registerTool(
    "get_month",
    {
      title: "Read a budget month",
      description:
        "The budget for one month: Ready to Assign, every category with its group, assigned, activity, available and target, every account with its balance and any inactive status (archived and excluded accounts are read-only, and positive People balances mean they owe the user), loans, and the user's settings. Defaults to the current month.",
      inputSchema: { month: month.optional() },
      annotations: read,
    },
    async ({ month }) => {
      const view = await ready(month);
      return reply({
        month: view.month,
        budgetName: view.budget.name,
        settings: view.budget.settings,
        groups: view.budget.groups,
        readyToAssign: view.readyToAssign,
        cash: view.cash,
        personalSpending: view.personalSpending,
        earnings: view.earnings,
        costToBeMe: view.costToBeMe,
        categories: view.categories,
        accounts: view.accounts,
        loans: view.loans,
      });
    },
  );

  server.registerTool(
    "list_transactions",
    {
      title: "List transactions",
      description: `Transactions in the user's accounts, newest first, filtered by any of account, category, payee text, or date range. Excluded transactions are visible only when you specify their accountId. ${CONVENTIONS}`,
      inputSchema: {
        accountId: z.string().optional(),
        categoryId: z.string().optional(),
        payee: z
          .string()
          .optional()
          .describe("Matches payees containing this text, ignoring case."),
        from: day.optional(),
        to: day.optional(),
        limit: z.number().int().min(1).max(500).default(100),
        offset: z.number().int().min(0).default(0),
      },
      annotations: read,
    },
    async (filter) => {
      const view = await ready();
      const payee = filter.payee?.toLowerCase();
      const excluded = new Set(
        view.budget.accounts
          .filter((account) => account.inactive === "excluded")
          .map((account) => account.id),
      );
      const matches = view.budget.transactions
        .filter(
          (transaction) =>
            !transaction.removed &&
            (filter.accountId
              ? transaction.accountId === filter.accountId
              : !excluded.has(transaction.accountId)) &&
            (!filter.categoryId ||
              transaction.categoryId === filter.categoryId ||
              transaction.lines?.some(
                (line) => line.categoryId === filter.categoryId,
              )) &&
            (!payee || transaction.payee.toLowerCase().includes(payee)) &&
            (!filter.from || transaction.date >= filter.from) &&
            (!filter.to || transaction.date <= filter.to),
        )
        .sort((a, b) => b.date.localeCompare(a.date));
      return reply({
        total: matches.length,
        transactions: matches.slice(
          filter.offset,
          filter.offset + filter.limit,
        ),
      });
    },
  );

  server.registerTool(
    "get_spending",
    {
      title: "Read personal spending",
      description:
        "The user's personal spending entries by month and category: their share of what they paid, plus their share of their partner's purchases. Repayments and settlements are not spending.",
      inputSchema: { from: month.optional(), to: month.optional() },
      annotations: read,
    },
    async ({ from, to }) => {
      await addCounterpartyAccounts(db, userId);
      const { entries } = await caller().budget.spending();
      return reply(
        entries.filter(
          (entry) =>
            (!from || entry.month >= from) && (!to || entry.month <= to),
        ),
      );
    },
  );

  server.registerTool(
    "get_partner",
    {
      title: "Read the partner ledger",
      description:
        "What the user and their partner owe each other: the partner ledger's shared purchases, settlements, the open payment request, the household's members, and any invitation the user has sent.",
      inputSchema: {},
      annotations: read,
    },
    async () => {
      const [view, invitation] = await Promise.all([
        ready(),
        caller().budget.invitation(),
      ]);
      return reply({
        members: view.members,
        partnerLedger: view.partnerLedger,
        partnerSettlements: view.partnerSettlements,
        partnerRequest: view.partnerRequest,
        partnerFunding: view.partnerFunding,
        sentInvitation: invitation,
      });
    },
  );

  server.registerTool(
    "get_banks",
    {
      title: "Read bank connections and the bank inbox",
      description:
        "The user's bank connections with their status and last update, and the bank inbox: imported bank activity waiting to be recorded, matched, approved or rejected with resolve_bank_item.",
      inputSchema: {},
      annotations: read,
    },
    async () => {
      const overview = await caller().budget.overview();
      return reply({
        connections: overview.connections,
        inbox: overview.imports,
      });
    },
  );

  if (access === "read") return server;

  server.registerTool(
    "change_budget",
    {
      title: "Change the budget",
      description: `Runs one command against the user's budget, exactly as the Caishen app would, and returns the rows it changed with an operationId. ${CONVENTIONS} Commands include transaction.upsert / remove / categorize / approve / merge, category and group add / rename / move / delete, account.add, account.reconcile and account.status (archive, exclude or restore an account), person.add, assign, assign.set, assign.batch, cover, target.set, loan.add, income.expect, settings.update, the partner.* commands, counterparty.receive for a repayment, and transaction.repayment to say which person paid an inflow already recorded (or null for nobody). To undo an earlier change, send {"type":"revert","targetOperationId":"<operationId>"}.`,
      inputSchema: { command: assistantCommandSchema },
      annotations: write,
    },
    async ({ command }) => {
      const id = randomUUID();
      const result = await caller().budget.execute({
        command: { ...command, id } as LedgerCommand,
        baseRevision: await revision(),
        clientId: "connected-assistant",
      });
      return reply(changed(id, result));
    },
  );

  server.registerTool(
    "resolve_bank_item",
    {
      title: "Resolve a bank inbox item",
      description: `Settles one item from get_banks' inbox. Pass the item's connectionId, logicalId and fingerprint, then one of: ignore true (reject it), existingTransactionId (match it to a transaction already in the budget with the same account, amount and date), or command (record it as a new transaction.upsert on the item's account, date and amount). With command, review "approve" also marks it reviewed. ${CONVENTIONS}`,
      inputSchema: {
        connectionId: z.string(),
        logicalId: z.string(),
        fingerprint: z.string(),
        ignore: z.boolean().default(false),
        existingTransactionId: z.string().optional(),
        review: z.enum(["approve", "enter"]).optional(),
        command: recordImportSchema.optional(),
      },
      annotations: write,
    },
    async (input) => {
      const operationId = randomUUID();
      const result = await caller().budget.resolveImport({
        connectionId: input.connectionId,
        logicalId: input.logicalId,
        expectedFingerprint: input.fingerprint,
        expectedRevision: await revision(),
        ignore: input.ignore,
        existingTransactionId: input.existingTransactionId,
        review: input.review,
        ...(input.command
          ? { command: { ...input.command, id: operationId } as Command }
          : { operationId }),
        ...(input.ignore ? { decidedAt: new Date().toISOString() } : {}),
      });
      return reply(changed(operationId, result));
    },
  );

  server.registerTool(
    "sync_banks",
    {
      title: "Update from the banks",
      description:
        "Fetches the latest activity from every bank connection now, as the app's refresh does. New activity lands in the bank inbox.",
      inputSchema: {},
      annotations: { ...write, destructiveHint: false, openWorldHint: true },
    },
    async () => {
      const { imported, updated } = await caller().budget.sync();
      return reply({ imported, updated });
    },
  );

  server.registerTool(
    "setup_budget",
    {
      title: "Create the user's budget",
      description:
        "Creates the budget for a Caishen user who has signed up but has none yet, with optional starter categories.",
      inputSchema: {
        name: z.string().trim().min(1).max(120).describe("The budget's name."),
        timezone: z
          .string()
          .max(100)
          .describe("An IANA timezone, like America/New_York."),
        categories: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(120),
              group: z.string().max(120),
            }),
          )
          .max(500)
          .default([]),
      },
      annotations: { ...write, destructiveHint: false },
    },
    async ({ name, timezone, categories }) => {
      const created = await caller().budget.onboard({
        name,
        timezone,
        month: budgetDay(timezone).slice(0, 7),
      });
      if (!categories.length) return reply({ created: true });
      await caller().budget.setupCategories({
        operationId: randomUUID(),
        expectedRevision: created.revision,
        categories: categories.map((category) => ({
          ...category,
          categoryId: `setup:${randomUUID()}`,
        })),
      });
      return reply({ created: true, categories: categories.length });
    },
  );

  server.registerTool(
    "invite_partner",
    {
      title: "Invite a partner",
      description:
        "An invitation is a handwritten card the user signs and sends themselves. This returns the link to the page where they write it; give it to the user.",
      inputSchema: {},
      annotations: read,
    },
    async () =>
      reply({
        link: `${origin}/app/settings/people`,
        next: "Open the link to sign the card, choose its paper, and send it.",
      }),
  );

  server.registerTool(
    "manage_invitation",
    {
      title: "Resend or cancel the invitation",
      description:
        "Resends the user's live partner invitation by email, or cancels it so its link stops working.",
      inputSchema: { action: z.enum(["resend", "cancel"]) },
      annotations: write,
    },
    async ({ action }) =>
      reply(
        action === "resend"
          ? await caller().budget.resendInvitation()
          : await caller().budget.cancelInvitation(),
      ),
  );

  server.registerTool(
    "join_partner",
    {
      title: "Accept a partner's invitation",
      description:
        "Joins the household of the partner who sent the user an invitation, from the invitation link the user pasted. A user with no budget yet also needs a budget name and timezone.",
      inputSchema: {
        invitationLink: z.string().url().max(2048),
        name: z.string().trim().min(1).max(120).optional(),
        timezone: z.string().max(100).optional(),
      },
      annotations: write,
    },
    async ({ invitationLink, name, timezone }) => {
      const token = /\/invite\/([^/?#]+)/.exec(
        new URL(invitationLink).pathname,
      )?.[1];
      if (!token) throw new Error("That isn't a Caishen invitation link.");
      const opened = await caller().budget.openInvitation({
        token: decodeURIComponent(token),
      });
      if (opened.status === "joined")
        return reply({ joined: true, alreadyJoined: true });
      if (opened.status !== "live")
        throw new Error(
          `This invitation can't be accepted (${opened.status}).`,
        );
      const overview = await caller().budget.overview();
      if (overview.status === "new") {
        if (!name || !timezone)
          throw new Error(
            "This user has no budget yet: pass a budget name and timezone too.",
          );
        await caller().budget.onboard({
          name,
          timezone,
          month: budgetDay(timezone).slice(0, 7),
          invitation: opened.id,
        });
      } else await caller().budget.joinInvitation({ id: opened.id });
      return reply({ joined: true, partner: opened.from });
    },
  );

  server.registerTool(
    "disconnect_partner",
    {
      title: "Disconnect from the partner",
      description:
        "Ends the partnership. Each side keeps the partner ledger as it stood, frozen, and the budgets stop sharing. Confirm with the user first; it can't be undone.",
      inputSchema: {},
      annotations: write,
    },
    async () => {
      await caller().budget.disconnect();
      return reply({ disconnected: true });
    },
  );

  server.registerTool(
    "delete_caishen_account",
    {
      title: "Delete the Caishen account",
      description:
        "Deleting the user's whole Caishen login and budget is done by the user in Caishen. This returns the link to that page. It is not for removing a budget account like a checking account or card.",
      inputSchema: {},
      annotations: read,
    },
    async () =>
      reply({
        link: `${origin}/app/settings`,
        next: "Open the link and use Delete account at the bottom of the page.",
      }),
  );

  return server;
}
