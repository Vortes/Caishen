import { createClerkClient } from "@clerk/backend";
import {
  clerk,
  clerkSetup,
  setupClerkTestingToken,
} from "@clerk/testing/playwright";
import { expect, test as base, type Page } from "@playwright/test";
import { createTRPCClient, httpLink } from "@trpc/client";
import { randomUUID } from "node:crypto";
import superjson from "superjson";

import {
  CLIENT_FORMAT,
  CLIENT_FORMAT_HEADER,
} from "../../src/domain/client-format";
import type { Command } from "../../src/domain/engine";
import { PrismaClient } from "../../src/generated/prisma/index.js";
import type { AppRouter } from "../../src/server/api/root";
import { e2eEnvironment, shellPath } from "./environment";
import { RunJournal, cleanupRun } from "./cleanup";
import { cleanupServices } from "./cleanup-clients";
import { deliverClerkProfile } from "./clerk-webhook-fixture";
import { calendarAt } from "./calendar";
import { showMonth } from "./shell-controls";

export { expect, shellPath };

type BudgetOptions = {
  name?: string;
  category?: string;
  // More categories in the default group, with nothing assigned.
  categories?: string[];
  account?: string;
  cash?: number;
  additionalAccounts?: {
    id: string;
    name: string;
    kind: "cash" | "credit";
    openingBalance: number;
  }[];
  purchase?: { payee: string; amount: number; reviewed?: boolean };
  uncategorizedPurchases?: { payee: string; amount: number }[];
  // Reviewed Groceries purchases with known ids, all on the budget's date, so
  // the register lists them by id, highest first.
  purchases?: { transactionId: string; payee: string; amount: number }[];
};
export type TestBudget = {
  userId: string;
  email: string;
  name: string;
  category: string;
  account: string;
  month: string;
  date: string;
  purchaseId: string;
};
type Identity = Pick<TestBudget, "userId" | "email">;
export type Budgets = {
  open: (page: Page, options?: BudgetOptions) => Promise<TestBudget>;
  acceptInvitation: (
    email: string,
    token: string,
    name: string,
  ) => Promise<string>;
  create: (options?: BudgetOptions) => Promise<TestBudget>;
  // Reserve an address before sending an invitation.
  newcomer: () => Promise<string>;
  // Marks the account signed up with `email` as this run's, for cleanup.
  claim: (page: Page, email: string) => Promise<string>;
  syncProfile: (userId: string) => Promise<void>;
  signIn: (page: Page, identity: Identity) => Promise<void>;
  asPartner: (
    identity: Identity,
    visit: (page: Page) => Promise<void>,
  ) => Promise<void>;
  signOut: (page: Page) => Promise<void>;
};

export function newTestPassword() {
  return `Caishen!${randomUUID()}`;
}

export function budgetApi(page: Page, baseURL: string) {
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${baseURL}/api/trpc`,
        transformer: superjson,
        headers: { [CLIENT_FORMAT_HEADER]: String(CLIENT_FORMAT) },
        fetch: async (url, options) => {
          const address =
            typeof url === "string"
              ? url
              : url instanceof URL
                ? url.href
                : url.url;
          const response = await page.context().request.fetch(address, {
            method: options?.method,
            // A bank sync may follow a long browser interaction. Don't reuse
            // a socket the local server may already have closed.
            headers: {
              ...Object.fromEntries(new Headers(options?.headers)),
              connection: "close",
            },
            data: typeof options?.body === "string" ? options.body : undefined,
          });
          return new Response(await response.text(), {
            status: response.status(),
            headers: response.headers(),
          });
        },
      }),
    ],
  });
}

// No saved auth files, shared identities, direct database seeding, or budget
// interception. The only database access verifies the target and removes
// records owned by identities created by this fixture invocation.
export const test = base.extend<{ budgets: Budgets; budget: TestBudget }>({
  budgets: async ({ browser, context: journeyContext, baseURL }, provide) => {
    const environment = e2eEnvironment(process.env);
    if (baseURL !== environment.baseURL)
      throw new Error(
        "The browser and managed test server must use the same origin.",
      );
    await clerkSetup({ dotenv: false });
    const auth = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
    const db = new PrismaClient();
    const journal = await RunJournal.create();
    const syncProfile = async (userId: string) => {
      const user = await auth.users.getUser(userId);
      if (user.privateMetadata.caishenE2ERun !== journal.runId)
        throw new Error("Refusing to sync a profile outside this E2E run.");
      await deliverClerkProfile(journeyContext.request, user);
    };
    const calendar = calendarAt(new Date());
    const { month } = calendar;
    // Clerk's email sign-in looks the user up again. Its search index may
    // not include a user we just created. Use the same ticket flow by ID.
    const authenticate = async (page: Page, { email, userId }: Identity) => {
      if (
        !journal.identities.some(
          (entry) => entry.email === email && entry.userId === userId,
        )
      )
        throw new Error("Refusing to sign in outside this E2E run.");
      await clerk.loaded({ page });
      const { token } = await auth.signInTokens.createSignInToken({
        userId,
        expiresInSeconds: 300,
      });
      await clerk.signIn({
        page,
        signInParams: { strategy: "ticket", ticket: token },
      });
      await page.waitForFunction((id) => window.Clerk?.user?.id === id, userId);
    };
    const waitForPlan = async (page: Page) => {
      await expect(
        page.getByRole("heading", { name: "Plan", exact: true }),
      ).toBeVisible();
      await showMonth(page, month);
    };
    const signIn = async (page: Page, identity: Identity) => {
      await authenticate(page, identity);
      await waitForPlan(page);
    };
    const signOut = async (page: Page) => {
      await clerk.signOut({ page, signOutOptions: { redirectUrl: shellPath } });
    };
    // Use a separate page for a partner or a budget that must already
    // exist when the journey starts signed out.
    const setupPage = () =>
      browser.newPage({
        baseURL,
        reducedMotion: "reduce",
        viewport: { width: 1440, height: 1000 },
        timezoneId: "America/Los_Angeles",
        locale: "en-US",
      });
    const startUser = async (page: Page, email: string, firstName: string) => {
      const user = await auth.users.createUser({
        emailAddress: [email],
        password: newTestPassword(),
        firstName,
        privateMetadata: { caishenE2ERun: journal.runId },
      });
      await journal.recordIdentity(email, user.id);
      if (
        user.privateMetadata.caishenE2ERun !== journal.runId ||
        user.primaryEmailAddress?.emailAddress !== email
      )
        throw new Error("Clerk returned an unexpected test identity.");
      await deliverClerkProfile(journeyContext.request, user);
      await setupClerkTestingToken({ page });
      await page.goto(shellPath);
      await authenticate(page, { email, userId: user.id });
      await expect(
        page.getByRole("heading", {
          name: "Welcome. Let’s set up your budget.",
        }),
      ).toBeVisible({ timeout: 30_000 });
      return { userId: user.id, api: budgetApi(page, environment.baseURL) };
    };
    const seed = async (page: Page, options: BudgetOptions = {}) => {
      const email = await journal.reserveIdentity();
      const { userId, api } = await startUser(page, email, "Caishen E2E");
      const budget: TestBudget = {
        userId,
        email,
        ...calendar,
        name: options.name ?? "Critical journey budget",
        category: options.category ?? "Groceries",
        account: options.account ?? "Checking",
        purchaseId: randomUUID(),
      };
      let { revision } = await api.budget.onboard.mutate({
        name: budget.name,
        month,
        timezone: "America/Los_Angeles",
      });
      // A mismatched server/database must fail before seeding financial data.
      await db.workspaceMember.findUniqueOrThrow({
        where: { clerkUserId: userId },
      });
      const commands: Command[] = [
        {
          type: "account.add",
          id: randomUUID(),
          accountId: "checking",
          name: budget.account,
          kind: "cash",
          date: budget.date,
          openingBalance: options.cash ?? 100_000,
        },
        {
          type: "category.add",
          id: randomUUID(),
          categoryId: "groceries",
          name: budget.category,
        },
        {
          type: "category.add",
          id: randomUUID(),
          categoryId: "gifts",
          name: "Gifts",
        },
        {
          type: "assign",
          id: randomUUID(),
          categoryId: "groceries",
          month,
          amount: 20_000,
        },
        {
          type: "assign",
          id: randomUUID(),
          categoryId: "gifts",
          month,
          amount: 10_000,
        },
      ];
      for (const name of options.categories ?? [])
        commands.push({
          type: "category.add",
          id: randomUUID(),
          categoryId: name.toLowerCase(),
          name,
        });
      for (const account of options.additionalAccounts ?? [])
        commands.push({
          ...account,
          type: "account.add",
          accountId: account.id,
          id: randomUUID(),
          date: budget.date,
        });
      if (options.purchase)
        commands.push({
          type: "transaction.upsert",
          id: randomUUID(),
          transactionId: budget.purchaseId,
          accountId: "checking",
          categoryId: "groceries",
          date: budget.date,
          payee: options.purchase.payee,
          amount: -options.purchase.amount,
          status: "posted",
          reviewed: options.purchase.reviewed ?? true,
        });
      for (const purchase of options.uncategorizedPurchases ?? [])
        commands.push({
          type: "transaction.upsert",
          id: randomUUID(),
          transactionId: randomUUID(),
          accountId: "checking",
          date: budget.date,
          payee: purchase.payee,
          amount: -purchase.amount,
          status: "posted",
          reviewed: true,
        });
      for (const purchase of options.purchases ?? [])
        commands.push({
          type: "transaction.upsert",
          id: randomUUID(),
          transactionId: purchase.transactionId,
          accountId: "checking",
          categoryId: "groceries",
          date: budget.date,
          payee: purchase.payee,
          amount: -purchase.amount,
          status: "posted",
          reviewed: true,
        });
      for (const command of commands) {
        ({ revision } = await api.budget.execute.mutate({
          command,
          baseRevision: revision,
          clientId: "e2e-fixture",
        }));
      }
      return budget;
    };
    try {
      await provide({
        signIn,
        signOut,
        asPartner: async (identity, visit) => {
          const page = await setupPage();
          try {
            await setupClerkTestingToken({ page });
            await page.goto(shellPath);
            await signIn(page, identity);
            await visit(page);
          } finally {
            await page.close();
          }
        },
        syncProfile,
        newcomer: () => journal.reserveIdentity(),
        claim: async (page, email) => {
          if (
            !journal.identities.some(
              (entry) => entry.email === email && !entry.userId,
            )
          )
            throw new Error("No outstanding reservation for this address.");
          await page.waitForFunction(() => !!window.Clerk?.user);
          const userId = await page.evaluate(() => window.Clerk.user!.id);
          const user = await auth.users.getUser(userId);
          if (user.primaryEmailAddress?.emailAddress !== email)
            throw new Error(
              "The signed-up user does not match the invitation.",
            );
          await auth.users.updateUserMetadata(user.id, {
            privateMetadata: { caishenE2ERun: journal.runId },
          });
          await journal.recordIdentity(email, user.id);
          return user.id;
        },
        open: async (page, options) => {
          // Seed through this browser's authenticated API. No second Clerk
          // session or saved auth state is needed to open the budget.
          const budget = await seed(page, options);
          await page.goto(shellPath);
          await waitForPlan(page);
          return budget;
        },
        create: async (options) => {
          const page = await setupPage();
          try {
            return await seed(page, options);
          } finally {
            await page.close();
          }
        },
        acceptInvitation: async (email, token, name) => {
          const page = await setupPage();
          try {
            const { userId, api } = await startUser(page, email, name);
            const invitation = await api.budget.openInvitation.query({ token });
            if (invitation.status !== "live" || invitation.email !== email)
              throw new Error(
                "Expected a live invitation for the new partner.",
              );
            await api.budget.onboard.mutate({
              invitation: invitation.id,
              name: `${name} budget`,
              month,
              timezone: "America/Los_Angeles",
            });
            return userId;
          } finally {
            await page.close();
          }
        },
      });
    } finally {
      // Attempt every cleanup even after partial setup or an assertion failure.
      const failures: unknown[] = [];
      try {
        await journeyContext.close();
      } catch (error) {
        failures.push(error);
      }
      try {
        await cleanupRun(
          journal,
          cleanupServices(auth, db, () => journal.userIds),
        );
      } catch (error) {
        failures.push(error);
      } finally {
        await db.$disconnect();
      }
      if (failures.length)
        throw new AggregateError(
          failures,
          `E2E cleanup failed for run ${journal.runId}. Use npm run test:e2e:cleanup -- ${journal.runId}.`,
        );
    }
  },
  budget: async ({ budgets, page }, provide) => {
    await provide(await budgets.open(page));
  },
});
