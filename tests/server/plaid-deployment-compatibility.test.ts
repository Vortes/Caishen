import assert from "node:assert/strict";
import test from "node:test";
import provider from "../stored-data/samples/BankAccount/shared.json" with { type: "json" };
import foreign from "../stored-data/samples/BankImport.reviews/foreign.json" with { type: "json" };
import unreadable from "../stored-data/samples/BankImport.reviews/unreadable.json" with { type: "json" };
import { decodeLegacyBankAccounts } from "../../src/server/services/bank-account-migration";

import {
  applyTransactionSync,
  normalizePlaidTransaction,
} from "../../src/server/integrations/transactions";
import type { BankMapping } from "../../src/server/services/bank-account-setup";
import type { ImportRowState } from "../../src/server/services/bank-import-rows";
import { applyQuarantine } from "../../src/server/services/bank-quarantine";
import {
  bankAccountDetails,
  bankInboxItems,
  readBankConnection,
} from "../../src/server/services/banks";

const mapping: BankMapping = { accountId: "checking", startDate: "2026-10-01" };
const now = new Date(provider.createdAt);

const checking = {
  ...provider,
  currentBalance: null,
  availableBalance: null,
  balancesAsOf: null,
  firstSeenAt: now,
  lastSeenAt: now,
  createdAt: now,
  updatedAt: now,
};

function inbox(
  column: unknown,
  rows?: Partial<ImportRowState>,
  link?: BankMapping,
) {
  const linkRow = link
    ? {
        id: "link-checking",
        bankAccountId: provider.id,
        workspaceId: "workspace-alice",
        userId: "alice",
        accountId: link.accountId,
        startDate: link.startDate,
        openingSnapshot: link.openingSnapshot ?? null,
        linkedAt: now,
        unlinkedAt: null,
      }
    : null;
  const connection = {
    id: "connection-alice",
    clerkUserId: "alice",
    imports: column,
    accountMappings: {},
    bankAccounts: rows || link ? [{ ...checking, link: linkRow }] : [],
  };
  assert.ok(decodeLegacyBankAccounts(connection));
  const imports = new Map<string, ImportRowState>();
  if (rows)
    imports.set(connection.id, {
      records: [],
      resolved: {},
      errors: {},
      reviews: {},
      ...rows,
    });
  const read = readBankConnection(connection, imports);
  assert.ok(read.status === "ready");
  assert.deepEqual(read.state.records, rows?.records ?? []);
  return bankInboxItems([read], undefined);
}

function bookshopRecords(id: string) {
  return applyTransactionSync(
    [],
    {
      added: [
        normalizePlaidTransaction({
          transaction_id: id,
          account_id: "provider-checking",
          pending: false,
          amount: 12.5,
          iso_currency_code: "USD",
          date: "2026-10-20",
          name: "Bookshop",
        }),
      ],
      modified: [],
      removed: [],
    },
    "connection-alice",
  ).records;
}

void test("budget loading accepts Plaid metadata and only shows imports after their account is added", () => {
  const records = bookshopRecords("purchase-one");
  const metadata = {
    accounts: [
      {
        accountId: "provider-checking",
        name: "Checking",
        officialName: null,
        mask: "1111",
        type: "depository",
        subtype: "checking",
        currentBalance: 1200.5,
        availableBalance: 1190,
        currency: "USD",
      },
    ],
    institutionId: "institution-one",
    institutionName: "Example Bank",
    transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
    synchronizedAccountIds: ["provider-checking"],
  };
  const imports = {
    records,
    resolved: {},
    errors: {},
    reviews: {},
    ...metadata,
  };

  assert.deepEqual(bankAccountDetails(imports), metadata);
  assert.deepEqual(inbox(metadata, { records }), []);
  const items = inbox(metadata, { records }, mapping);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.payee, "Bookshop");
  assert.equal(items[0]!.amount, -1250);
  assert.equal(items[0]!.providerAccountId, "provider-checking");
  assert.equal(items[0]!.accountId, "checking");
  // Import state the column held before rows is never read from it.
  assert.deepEqual(inbox(imports, undefined, mapping), []);
});

void test("the bank inbox only shows unreadable transactions for accounts that have been added", () => {
  const reviews = applyQuarantine(
    {},
    "connection-alice",
    { added: [], modified: [], removed: [] },
    [
      {
        providerTransactionId: "checking-purchase",
        providerAccountId: "provider-checking",
        reason: "unsupported_currency",
        pending: false,
        date: "2026-10-20",
        name: "Checking purchase",
        amount: 12.5,
        currency: "CAD",
      },
      {
        providerTransactionId: "unadded-purchase",
        providerAccountId: "provider-unadded",
        reason: "unreadable",
        pending: false,
        date: "2026-10-20",
        name: "Unadded account purchase",
        amount: null,
        currency: "USD",
      },
    ],
    "2026-10-20",
  );

  const items = inbox({}, { reviews }, mapping);
  assert.deepEqual(
    items.map(({ payee, accountId, quarantined }) => ({
      payee,
      accountId,
      quarantined,
    })),
    [{ payee: "Checking purchase", accountId: "checking", quarantined: true }],
  );
});

void test("budget loading still accepts connections saved before Plaid account metadata", () => {
  const imports = { records: [], resolved: {}, errors: {} };

  assert.deepEqual(bankAccountDetails(imports), {
    accounts: [],
    institutionId: null,
    institutionName: null,
    transactionStatus: null,
    synchronizedAccountIds: [],
  });
  assert.deepEqual(inbox(imports), []);
});

void test("saved quarantine reviews still show the foreign amount and fall back to the received date for unreadable activity", () => {
  const reviews = {
    "plaid-quarantine:connection-alice:foreign": foreign,
    "plaid-quarantine:connection-alice:unreadable": unreadable,
  };
  const items = inbox({}, { reviews }, mapping);
  assert.deepEqual(
    items.map(({ payee, date, amount, quarantined }) => ({
      payee,
      date,
      amount,
      quarantined,
    })),
    [
      {
        payee: "Canadian fuel",
        date: "2026-10-19",
        amount: 0,
        quarantined: true,
      },
      {
        payee: "Unreadable bank transaction",
        date: "2026-10-20",
        amount: 0,
        quarantined: true,
      },
    ],
  );
  assert.match(items[0]!.error!, /CAD 12[.]50 outflow/);
  assert.match(items[1]!.error!, /can't read/);
});

void test("bank inbox items carry eligible and changed opening-snapshot facts without prose errors", () => {
  const records = bookshopRecords("opening");
  const eligible = inbox({}, { records }, mapping);
  assert.equal(eligible[0]!.eligibility, "eligible");
  const changed = inbox(
    {},
    { records },
    {
      ...mapping,
      openingSnapshot: {
        postedImportIds: [],
        fingerprints: {},
        reviewImportIds: [records[0]!.id],
      },
    },
  );
  assert.equal(changed[0]!.eligibility, "opening_snapshot_changed");
  assert.equal(changed[0]!.error, null);
});

void test("a valid empty provider-row projection never revives legacy account lists", () => {
  const connection = {
    id: "empty-provider-rows",
    clerkUserId: "alice",
    bankAccounts: [],
    imports: {
      accounts: [
        {
          accountId: "old-checking",
          name: "Old checking",
          officialName: null,
          mask: "1234",
          type: "depository",
          subtype: "checking",
          currency: "USD",
          currentBalance: 100,
          availableBalance: 100,
        },
      ],
      synchronizedAccountIds: ["old-checking"],
    },
    accountMappings: {
      "old-checking": { accountId: "checking", startDate: "2026-10-01" },
    },
    unavailableAccountIds: ["old-checking"],
  };
  const read = readBankConnection(connection, new Map());
  assert.ok(read.status === "ready", "Valid empty rows should load");
  assert.deepEqual(read.state.accounts, []);
  assert.deepEqual(read.state.synchronizedAccountIds, []);
  assert.deepEqual(read.mappings, {});
  assert.deepEqual(read.connection.unavailableAccountIds, []);
});
