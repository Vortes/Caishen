import { createClerkClient, type User } from "@clerk/backend";
import {
  clerk,
  clerkSetup,
  setupClerkTestingToken,
} from "@clerk/testing/playwright";
import {
  expect,
  test as base,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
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

export function budgetApi(request: APIRequestContext, baseURL: string) {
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
          const response = await request.fetch(address, {
            method: options?.method,
            headers: Object.fromEntries(new Headers(options?.headers)),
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
type Budgets = {
  create: (options?: BudgetOptions) => Promise<TestBudget>;
  // An address for someone who signs up in the browser during the test.
  newcomer: () => Promise<string>;
  // Marks the account signed up with `email` as this run's, for cleanup.
  claim: (email: string) => Promise<string>;
  syncProfile: (userId: string) => Promise<void>;
  signIn: (page: Page, budget: TestBudget) => Promise<void>;
  signOut: (page: Page) => Promise<void>;
};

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
    const deliverProfile = async (user: User) => {
      if (user.privateMetadata.caishenE2ERun !== journal.runId)
        throw new Error("Refusing to sync a profile outside this E2E run.");
      await deliverClerkProfile(journeyContext.request, user);
    };
    const calendar = calendarAt(new Date());
    const { month } = calendar;
    const signInOwner = async (page: Page, budget: TestBudget) => {
      const userId = journal.identities.find(
        ({ email }) => email === budget.email,
      )?.userId;
      if (!userId || userId !== budget.userId)
        throw new Error("Budget owner does not match its E2E reservation.");

      // Match Clerk's email helper without listing and counting users again.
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
    const signIn = async (page: Page, budget: TestBudget) => {
      await setupClerkTestingToken({ page });
      await signInOwner(page, budget);
      await expect(
        page.getByRole("heading", { name: "Plan", exact: true }),
      ).toBeVisible();
      await showMonth(page, budget.month);
    };
    const signOut = async (page: Page) => {
      await clerk.signOut({ page, signOutOptions: { redirectUrl: shellPath } });
    };
    try {
      await provide({
        signIn,
        signOut,
        syncProfile: async (userId) =>
          deliverProfile(await auth.users.getUser(userId)),
        newcomer: () => journal.reserveIdentity(),
        claim: async (email) => {
          const reservation = journal.identities.find(
            (entry) => entry.email === email,
          );
          if (!reservation) throw new Error("Unreserved E2E email address.");
          const { data } = await auth.users.getUserList({
            emailAddress: [email],
            limit: 2,
          });
          const [user] = data;
          if (!user) throw new Error("The newcomer's account wasn't created.");
          const owner = user.privateMetadata.caishenE2ERun;
          if (
            data.length !== 1 ||
            !user.emailAddresses.some(
              (address) => address.emailAddress === email,
            ) ||
            (reservation.userId && reservation.userId !== user.id) ||
            (owner !== undefined && owner !== journal.runId)
          )
            throw new Error("Refusing to claim an unrelated E2E identity.");
          await auth.users.updateUserMetadata(user.id, {
            privateMetadata: { caishenE2ERun: journal.runId },
          });
          await journal.recordIdentity(email, user.id);
          return user.id;
        },
        create: async (options = {}) => {
          const email = await journal.reserveIdentity();
          const user = await auth.users.createUser({
            emailAddress: [email],
            password: `Caishen!${randomUUID()}`,
            firstName: "Caishen E2E",
            privateMetadata: { caishenE2ERun: journal.runId },
          });
          if (user.primaryEmailAddress?.emailAddress !== email)
            throw new Error("Created user does not match its E2E reservation.");
          await journal.recordIdentity(email, user.id);
          await deliverProfile(user);
          const budget: TestBudget = {
            userId: user.id,
            email,
            ...calendar,
            name: options.name ?? "Critical journey budget",
            category: options.category ?? "Groceries",
            account: options.account ?? "Checking",
            purchaseId: randomUUID(),
          };
          const context = await browser.newContext({
            baseURL,
            timezoneId: "America/Los_Angeles",
            locale: "en-US",
          });
          try {
            const page = await context.newPage();
            await setupClerkTestingToken({ page });
            await page.goto(shellPath);
            await signInOwner(page, budget);
            await expect(
              page.getByRole("heading", {
                name: "Welcome. Let’s set up your budget.",
              }),
            ).toBeVisible({ timeout: 30_000 });
            const api = budgetApi(context.request, baseURL);
            let { revision } = await api.budget.onboard.mutate({
              name: budget.name,
              month,
              timezone: "America/Los_Angeles",
            });
            // A mismatched server/database must fail before seeding financial data.
            await db.workspaceMember.findUniqueOrThrow({
              where: { clerkUserId: user.id },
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
            const addPurchase = (
              purchase: { payee: string; amount: number; reviewed?: boolean },
              transactionId: string,
              categoryId?: string,
            ) => {
              commands.push({
                type: "transaction.upsert",
                id: randomUUID(),
                transactionId,
                accountId: "checking",
                ...(categoryId ? { categoryId } : {}),
                date: budget.date,
                payee: purchase.payee,
                amount: -purchase.amount,
                status: "posted",
                reviewed: purchase.reviewed ?? true,
              });
            };
            if (options.purchase)
              addPurchase(options.purchase, budget.purchaseId, "groceries");
            for (const purchase of options.uncategorizedPurchases ?? [])
              addPurchase(purchase, randomUUID());
            for (const purchase of options.purchases ?? [])
              addPurchase(purchase, purchase.transactionId, "groceries");
            for (const command of commands) {
              ({ revision } = await api.budget.execute.mutate({
                command,
                baseRevision: revision,
                clientId: "e2e-fixture",
              }));
            }
            return budget;
          } finally {
            await context.close();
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
    const budget = await budgets.create();
    await page.goto(shellPath);
    await budgets.signIn(page, budget);
    await provide(budget);
  },
});
