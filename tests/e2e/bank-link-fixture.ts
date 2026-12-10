import { createTRPCClient, httpLink } from "@trpc/client";
import type { Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import superjson from "superjson";
import type { AppRouter } from "../../src/server/api/root";
import type { PlaidLinkMetadata } from "../../src/lib/plaid-link-metadata";
import {
  CLIENT_FORMAT,
  CLIENT_FORMAT_HEADER,
} from "../../src/domain/client-format";
import { expect } from "./shell-fixture";

export const checking = {
  id: "provider-checking",
  name: "Everyday Checking",
  mask: "1234",
  type: "depository",
  subtype: "checking",
};
const savings = {
  id: "provider-savings",
  name: "Savings",
  mask: "9876",
  type: "depository",
  subtype: "savings",
};
const card = {
  id: "provider-card",
  name: "Rewards Card",
  mask: "4321",
  type: "credit",
  subtype: "credit card",
};
export type Verdict = "all" | "some" | "none" | "unknown";
type FixtureTransaction = {
  transaction_id: string;
  account_id: string;
  pending: boolean;
  pending_transaction_id?: string;
  amount: number;
  iso_currency_code: "USD";
  date: string;
  name: string;
};
type FixtureUpdate = {
  added: FixtureTransaction[];
  removed: { transaction_id: string; account_id: string }[];
};
const publicToken = (
  accounts: PlaidLinkMetadata["accounts"],
  transactions: FixtureTransaction[] = [],
  updates: FixtureUpdate[] = [],
) =>
  // Deflated to fit the length the app allows a public token.
  `caishen-e2e-plaid:${deflateRawSync(JSON.stringify({ id: randomUUID(), accounts, transactions, updates })).toString("base64url")}`;

// What a bank reports of one transaction. Plaid's sign: money leaving the
// account is positive.
type BankTransaction = {
  date: string;
  amount: number;
  name: string;
  // On the bank's credit card instead of its checking account.
  card?: boolean;
  pending?: boolean;
  // A name for a later update to refer to.
  id?: string;
  // The pending transaction this one is the posted version of.
  posts?: string;
};

function bankApi(page: Page, baseURL: string) {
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

export async function seedConnectedBank(page: Page, baseURL: string) {
  const api = bankApi(page, baseURL);
  await api.budget.plaidExchange.mutate({
    publicToken: publicToken([checking]),
    metadata: {
      institution: { institution_id: "ins-e2e-chase" },
      accounts: [checking],
    },
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Plan", exact: true }),
  ).toBeVisible();
}

// Uses the real connection, setup, and update APIs. Only Plaid's responses
// are fixtures; what the app makes of them is application work. The first
// update after setup brings the transactions, and each update after that
// brings the next of `updates`.
export async function connectBank(
  page: Page,
  baseURL: string,
  bank: {
    account: string;
    // The budget's name for the bank's credit card, when it has one.
    card?: string;
    transactions: BankTransaction[];
    updates?: BankTransaction[][];
  },
) {
  const api = bankApi(page, baseURL);
  const accounts = bank.card ? [checking, card] : [checking];
  const run = randomUUID();
  const id = (name: string) => `transaction-${run}-${name}`;
  const account = (transaction: BankTransaction) =>
    transaction.card ? card.id : checking.id;
  const fact = (transaction: BankTransaction): FixtureTransaction => ({
    transaction_id: transaction.id
      ? id(transaction.id)
      : `transaction-${randomUUID()}`,
    account_id: account(transaction),
    pending: transaction.pending ?? false,
    ...(transaction.posts
      ? { pending_transaction_id: id(transaction.posts) }
      : {}),
    iso_currency_code: "USD",
    date: transaction.date,
    amount: transaction.amount,
    name: transaction.name,
  });
  const connection = await api.budget.plaidExchange.mutate({
    publicToken: publicToken(
      accounts,
      bank.transactions.map(fact),
      bank.updates?.map((update) => ({
        added: update.map(fact),
        removed: update.flatMap((transaction) =>
          transaction.posts
            ? [
                {
                  transaction_id: id(transaction.posts),
                  account_id: account(transaction),
                },
              ]
            : [],
        ),
      })),
    ),
    metadata: {
      institution: { institution_id: "ins-e2e-chase" },
      accounts,
    },
  });
  await api.budget.sync.mutate();
  const { revision } = await api.budget.state.query({
    month: bank.transactions[0]!.date.slice(0, 7),
  });
  await api.budget.setupBankAccounts.mutate({
    connectionId: connection.id,
    operationId: randomUUID(),
    expectedRevision: revision,
    accounts: [
      {
        providerAccountId: checking.id,
        name: bank.account,
        expectedBalance: 1000,
      },
      ...(bank.card
        ? [
            {
              providerAccountId: card.id,
              name: bank.card,
              expectedBalance: 1000,
            },
          ]
        : []),
    ],
  });
  return { sync: () => api.budget.sync.mutate() };
}

// Matching the two partners' payments is application work.
export const connectSettlementBank = (
  page: Page,
  baseURL: string,
  payment: { date: string; amount: number; name: string },
) =>
  connectBank(page, baseURL, {
    account: "Settlement checking",
    transactions: [payment],
  });

export async function completePlaidLink(page: Page, verdict: Verdict) {
  const accounts =
    verdict === "all"
      ? [checking]
      : verdict === "some"
        ? [checking, savings]
        : verdict === "none"
          ? [savings]
          : [{ ...checking, id: "new-checking", mask: null }];
  const metadata: PlaidLinkMetadata = {
    institution: { institution_id: "ins-e2e-chase" },
    accounts,
  };
  const token = publicToken(accounts);
  await page.route(
    "https://cdn.plaid.com/link/v2/stable/link-initialize.js",
    (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `window.Plaid = { create(options) { let dialog; return { open() { if (options.token === 'e2e-update-link') { dialog = document.createElement('dialog'); dialog.setAttribute('aria-label', 'Plaid account selection'); dialog.textContent = 'Choose accounts to share with Caishen'; document.body.appendChild(dialog); dialog.showModal(); } else options.onSuccess(${JSON.stringify(token)}, ${JSON.stringify(metadata)}); }, destroy() { dialog?.remove(); } }; } };`,
      }),
  );
  const issues = page.getByRole("button", {
    name: "Collapse issues badge",
    exact: true,
  });
  if (await issues.isVisible()) await issues.click();
  const widths = page.getByRole("button", {
    name: "Panel widths",
    exact: true,
    expanded: true,
  });
  if (await widths.isVisible()) await widths.click();
  await page.getByRole("button", { name: "Banks", exact: true }).click();
  await page
    .getByRole("button", { name: "Connect a bank", exact: true })
    .click();
  return page.getByRole("dialog", {
    name:
      verdict === "all"
        ? "These accounts are already connected"
        : "You already connected this bank",
    exact: true,
  });
}

export async function bankCount(page: Page, count: number) {
  const issues = page.getByRole("button", {
    name: "Collapse issues badge",
    exact: true,
  });
  if (await issues.isVisible()) await issues.click();
  const widths = page.getByRole("button", {
    name: "Panel widths",
    exact: true,
    expanded: true,
  });
  if (await widths.isVisible()) await widths.click();
  await page.getByRole("button", { name: "Banks", exact: true }).click();
  const banks = page.getByRole("dialog", {
    name: "Connected banks",
    exact: true,
  });
  await expect(banks.getByText("Chase", { exact: true })).toHaveCount(count);
  await page.keyboard.press("Escape");
}
