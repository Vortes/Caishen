import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createTRPCClient } from "@trpc/client";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import {
  SyncError,
  type SyncTransport,
} from "../../src/components/sync/transport";
import { trpcTransport } from "../../src/components/sync/trpc-transport";
import {
  addMember,
  createBook,
  execute,
  type Book,
  type LedgerCommand,
} from "../../src/domain/engine";
import { withPeople } from "../../src/domain/people";
import type { ChangeSet, WireRow } from "../../src/domain/rows";
import { PrismaClient } from "../../src/generated/prisma";
import { CLIENT_FORMAT } from "../../src/domain/client-format";
import { personAccountId } from "../../src/domain/engine";
import {
  ObservedRevision,
  revisionResponseMeta,
} from "../../src/server/api/revision-header";
import { appRouter, type AppRouter } from "../../src/server/api/root";
import { assertDevelopmentDatabase } from "../../src/server/dev/development-database";
import { pruneOperations } from "../../src/server/storage/rows";
import { appLinks } from "../../src/trpc/links";
import { componentFetch } from "../components/component-server";
import { FakeServer } from "../components/sync/fake-server";
import { syntheticBook } from "../domain/fixtures/synthetic-book";
import { createHousehold, databaseClientBuild as build } from "./fixtures";

// The component tests run the interface against a fake server
// (tests/components/sync/fake-server.ts). Here the same conversation is
// held with that fake and with the real server on a real database, each
// through the browser's own transport, and the two must answer alike: what
// the component tests prove about the interface then holds for the app.
assertDevelopmentDatabase(process.env);
const db = new PrismaClient();
const users: string[] = [];
const workspaces: string[] = [];

test.after(async () => {
  await db.workspace.deleteMany({ where: { id: { in: workspaces } } });
  await db.user.deleteMany({ where: { clerkUserId: { in: users } } });
  await db.$disconnect();
});

type People = { alex: string; jordan: string; newcomer: string };
type Browsers = Record<keyof People, SyncTransport>;
/** The browsers, and a way to make the server forget old change sets. */
type Servers = { browsers: Browsers; forget: () => Promise<void> };

// Alex and Jordan's household, each with a checking account and Rent.
function household({ alex, jordan }: People): Book {
  let book = withPeople(
    addMember(createBook(alex, "Alex", "2026-09"), jordan, "Jordan", "2026-09"),
  );
  for (const [index, actor] of [alex, jordan].entries()) {
    book = execute(book, actor, {
      type: "account.add",
      id: `setup-account-${index}`,
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance: 500_000,
    });
    book = execute(book, actor, {
      type: "category.add",
      id: `setup-category-${index}`,
      categoryId: "rent",
      name: "Rent",
    });
  }
  return book;
}

const browser = (fetch: typeof globalThis.fetch) =>
  trpcTransport(
    createTRPCClient<AppRouter>({
      links: appLinks({ url: "http://caishen.test/api/trpc", fetch }),
    }),
  );

function browsersFor(
  people: People,
  fetchFor: (userId: string) => typeof fetch,
): Browsers {
  return {
    alex: browser(fetchFor(people.alex)),
    jordan: browser(fetchFor(people.jordan)),
    newcomer: browser(fetchFor(people.newcomer)),
  };
}

function fakeBrowsers(people: People): Servers {
  const server = new FakeServer(household(people));
  server.withoutBudget.add(people.newcomer);
  return {
    browsers: browsersFor(people, (userId) => componentFetch(server, userId)),
    forget: async () => {
      server.keepsChangeSets = false;
    },
  };
}

async function realBrowsers(
  people: People,
  book = household(people),
): Promise<Servers> {
  users.push(...Object.values(people));
  await db.user.createMany({
    data: Object.values(people).map((clerkUserId) => ({ clerkUserId })),
  });
  const workspaceId = await createHousehold(db, book);
  workspaces.push(workspaceId);
  const browsers = browsersFor(people, (userId) => async (address, init) => {
    const request = new Request(address, init);
    return fetchRequestHandler({
      endpoint: "/api/trpc",
      req: request,
      router: appRouter,
      createContext: () => ({
        db,
        userId,
        revision: new ObservedRevision(),
        headers: request.headers,
      }),
      responseMeta: revisionResponseMeta,
    });
  });
  return {
    browsers,
    forget: async () => {
      await pruneOperations(db, new Date(Date.now() + 60_000), workspaceId);
    },
  };
}

void test("a cursor page confirms its pinned revision only while the household is unchanged", async () => {
  const book = withPeople(
    syntheticBook({
      seed: 7,
      startMonth: "2020-01",
      months: 24,
      transactionsPerMonth: 150,
      assignmentsPerMonth: 30,
    }),
  );
  const { browsers } = await realBrowsers(
    { alex: "alex", jordan: "jordan", newcomer: "newcomer" },
    book,
  );
  const { alex, jordan } = browsers;
  const input = { since: null, clientBuild: build };
  const first = await alex.pull(input);
  assert.ok(first.nextCursor);
  assert.equal("atCurrentRevision" in first, false);
  const middle = await alex.pull({ ...input, cursor: first.nextCursor });
  assert.ok(middle.nextCursor);
  assert.equal(middle.atCurrentRevision, true);
  const continuation = { ...input, cursor: middle.nextCursor };
  const stable = await alex.pull(continuation);
  assert.equal(stable.atCurrentRevision, true);

  // Even an edit outside Alex's rows advances the household revision.
  await jordan.execute({
    baseRevision: first.revision,
    clientId: "jordan",
    command: {
      type: "income.expect",
      id: "pay",
      month: "2020-02",
      amount: 50_000,
    },
  });
  const raced = await alex.pull(continuation);
  assert.equal(raced.revision, first.revision);
  assert.equal("atCurrentRevision" in raced, false);
});

/**
 * One conversation between two partners' browsers and a server, as a list
 * of what the server answered. Revisions count from the first pull's, since
 * the two servers start their households at different revisions.
 */
async function conversation({ browsers, forget }: Servers, people: People) {
  const { alex, jordan, newcomer } = browsers;
  const serverTime = new Date().toISOString();
  let start = 0;
  const relative = (revision: number | undefined) =>
    revision === undefined ? undefined : revision - start;
  const rows = (list: WireRow[]) =>
    list
      // A row that didn't exist before a change is sent at revision 0.
      .map((row) => ({
        ...row,
        revision: row.revision === 0 ? 0 : relative(row.revision),
      }))
      .sort((a, b) => (`${a.table} ${a.id}` < `${b.table} ${b.id}` ? -1 : 1));
  const changes = (changeSet: ChangeSet | null) => {
    if (!changeSet) return null;
    const keys = (list: WireRow[]) => list.map(({ table, id }) => [table, id]);
    assert.deepEqual(keys(changeSet.after), keys(changeSet.before));
    return {
      operationId: changeSet.operationId,
      revision: relative(changeSet.revision),
      before: rows(changeSet.before),
      after: rows(changeSet.after),
    };
  };
  const pulled = async (
    who: SyncTransport,
    since: number | null,
    clientBuild = build,
  ) => {
    const page = await who.pull({
      since: since === null ? null : since + start,
      clientBuild,
    });
    return {
      ...page,
      revision: relative(page.revision),
      rows: rows(page.rows),
      confirmedOperationIds: [...page.confirmedOperationIds].sort(),
    };
  };
  const sent = async (
    who: SyncTransport,
    command: LedgerCommand,
    baseRevision: number,
  ) => {
    try {
      const result = await who.execute({
        command,
        baseRevision: baseRevision + start,
        clientId: "contract-tab",
      });
      if (command.type === "transaction.upsert" && command.counterpartyShare) {
        const history = result.changeSet?.after.find(
          (row) =>
            row.table === "transactionHistory" &&
            row.data?.transactionId === command.transactionId,
        );
        assert.ok(history?.table === "transactionHistory");
        assert.equal(history.data?.at, serverTime);
      }
      return {
        revision: relative(result.revision),
        rebased: result.rebased,
        changeSet: changes(result.changeSet),
      };
    } catch (error) {
      return refused(error);
    }
  };
  const refused = (error: unknown) => {
    if (!(error instanceof SyncError)) throw error;
    return {
      refused: error.kind,
      message: error.message,
      revision: relative(error.revision),
    };
  };
  const assign = (
    id: string,
    amount: number,
    categoryId = "rent",
  ): LedgerCommand => ({
    type: "assign",
    id,
    categoryId,
    month: "2026-10",
    amount,
  });

  start = (await alex.pull({ since: null, clientBuild: build })).revision;
  const said: Record<string, unknown> = {};
  said["Alex's first pull brings his rows"] = await pulled(alex, null);
  said["Jordan's first pull brings hers"] = await pulled(jordan, null);
  said["Alex assigns to Rent"] = await sent(
    alex,
    assign("alex-rent", 1_000),
    0,
  );
  said["sent again, it answers as it first did"] = await sent(
    alex,
    assign("alex-rent", 1_000),
    0,
  );
  said["the same operation with other data is refused"] = await sent(
    alex,
    assign("alex-rent", 2_000),
    1,
  );
  said["a command the budget's rules refuse"] = await sent(
    alex,
    assign("alex-nowhere", 1_000, "no-such-category"),
    1,
  );
  said["Jordan's own change from an older revision runs again"] = await sent(
    jordan,
    assign("jordan-rent", 3_000),
    0,
  );
  said["a change to what both partners share, from an older revision"] =
    await sent(
      jordan,
      {
        type: "partner.request",
        id: "jordan-asks",
        requestId: "october",
        date: "2026-10-10",
        amount: 8_000,
      },
      0,
    );
  said["Alex pulls what changed since his first pull"] = await pulled(alex, 0);
  said["Jordan pulls what changed since hers"] = await pulled(jordan, 0);
  said["Jordan can't undo Alex's change"] = await sent(
    jordan,
    {
      type: "revert",
      id: "jordan-undoes-alex",
      targetOperationId: "alex-rent",
    },
    2,
  );
  said["Alex undoes his own"] = await sent(
    alex,
    { type: "revert", id: "alex-undoes", targetOperationId: "alex-rent" },
    2,
  );
  said["someone without a budget pulls"] = await pulled(newcomer, null).catch(
    refused,
  );
  said["a browser too old to read the rows pulls"] = await alex
    .pull({ since: null, clientBuild: "1:old" })
    .catch(refused);
  said["a browser of this format from another build pulls"] = await pulled(
    alex,
    3,
    `${CLIENT_FORMAT}:another-build`,
  ).catch(refused);
  said["Jordan sends Alex's operation as her own"] = await sent(
    jordan,
    assign("alex-rent", 1_000),
    3,
  );
  said["a command from a revision the server hasn't reached"] = await sent(
    alex,
    assign("alex-ahead", 500),
    9,
  );
  said["a command the server can't read"] = await sent(
    alex,
    { ...assign("alex-unreadable", 500), amount: "lots" } as never,
    3,
  );
  said["someone without a budget saves"] = await sent(
    newcomer,
    assign("newcomer-rent", 500),
    3,
  );
  const purchase = (
    id: string,
    date: string,
    counterpartyShare?: { accountId: string; amount: number },
  ): LedgerCommand => ({
    type: "transaction.upsert",
    id,
    transactionId: id,
    accountId: "checking",
    date,
    amount: -6_000,
    payee: "Market",
    categoryId: "rent",
    recordedAt: "2026-10-05T12:00:00.000Z",
    ...(counterpartyShare ? { counterpartyShare } : {}),
  });
  said["Alex records a purchase"] = await sent(
    alex,
    purchase("alex-market", "2026-10-05"),
    3,
  );
  said["a purchase dated after today is refused"] = await sent(
    alex,
    purchase("alex-future", "2099-01-01"),
    4,
  );
  said["Jordan's purchase shared with Alex, from an older revision"] =
    await sent(
      jordan,
      purchase("jordan-dinner", "2026-10-06", {
        accountId: personAccountId(`linked-${people.alex}`),
        amount: 3_000,
      }),
      3,
    );
  said["Alex pulls everything again"] = await pulled(alex, null);
  said["a browser ahead of the server pulls"] = await pulled(alex, 50);
  await forget();
  said["once the server forgets change sets, a retry answers without one"] =
    await sent(alex, assign("alex-rent", 1_000), 0);
  said["an undo of a change the server forgot is refused"] = await sent(
    alex,
    {
      type: "revert",
      id: "alex-undoes-market",
      targetOperationId: "alex-market",
    },
    5,
  );
  // As JSON, so a field left out and a field sent as undefined are the same
  // answer.
  return JSON.parse(JSON.stringify(said)) as Record<string, unknown>;
}

void test("the fake server the component tests use answers a browser exactly as the real server does", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
  const run = randomUUID();
  const people = {
    alex: `contract-alex-${run}`,
    jordan: `contract-jordan-${run}`,
    newcomer: `contract-newcomer-${run}`,
  };
  const real = await conversation(await realBrowsers(people), people);
  const fake = await conversation(fakeBrowsers(people), people);
  for (const step of Object.keys(real))
    assert.deepStrictEqual(fake[step], real[step], step);

  // The conversation was the one intended, not two servers agreeing on
  // refusing everything.
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(real).map(([step, answer]) => [
        step,
        (answer as { refused?: string }).refused ?? "answered",
      ]),
    ),
    {
      "Alex's first pull brings his rows": "answered",
      "Jordan's first pull brings hers": "answered",
      "Alex assigns to Rent": "answered",
      "sent again, it answers as it first did": "answered",
      "the same operation with other data is refused": "rejected",
      "a command the budget's rules refuse": "rejected",
      "Jordan's own change from an older revision runs again": "answered",
      "a change to what both partners share, from an older revision":
        "conflict",
      "Alex pulls what changed since his first pull": "answered",
      "Jordan pulls what changed since hers": "answered",
      "Jordan can't undo Alex's change": "revertRefused",
      "Alex undoes his own": "answered",
      "someone without a budget pulls": "noBudget",
      "a browser too old to read the rows pulls": "staleClient",
      "a browser of this format from another build pulls": "answered",
      "Jordan sends Alex's operation as her own": "rejected",
      "a command from a revision the server hasn't reached": "conflict",
      "a command the server can't read": "rejected",
      "someone without a budget saves": "rejected",
      "Alex records a purchase": "answered",
      "a purchase dated after today is refused": "rejected",
      "Jordan's purchase shared with Alex, from an older revision": "answered",
      "Alex pulls everything again": "answered",
      "a browser ahead of the server pulls": "answered",
      "once the server forgets change sets, a retry answers without one":
        "answered",
      "an undo of a change the server forgot is refused": "revertRefused",
    },
  );
});
