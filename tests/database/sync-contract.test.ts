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
import {
  ObservedRevision,
  revisionResponseMeta,
} from "../../src/server/api/revision-header";
import { appRouter, type AppRouter } from "../../src/server/api/root";
import { assertDevelopmentDatabase } from "../../src/server/dev/development-database";
import { appLinks } from "../../src/trpc/links";
import { componentFetch } from "../components/component-server";
import { FakeServer } from "../components/sync/fake-server";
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

function fakeBrowsers(people: People): Browsers {
  const server = new FakeServer(household(people));
  server.requiredBuild = build;
  server.withoutBudget.add(people.newcomer);
  const browsers = {} as Browsers;
  for (const [name, userId] of Object.entries(people))
    browsers[name as keyof People] = browser(componentFetch(server, userId));
  return browsers;
}

async function realBrowsers(people: People): Promise<Browsers> {
  users.push(...Object.values(people));
  await db.user.createMany({
    data: Object.values(people).map((clerkUserId) => ({ clerkUserId })),
  });
  workspaces.push(await createHousehold(db, household(people)));
  const browsers = {} as Browsers;
  for (const [name, userId] of Object.entries(people))
    browsers[name as keyof People] = browser(async (address, init) => {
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
  return browsers;
}

/**
 * One conversation between two partners' browsers and a server, as a list
 * of what the server answered. Revisions count from the first pull's, since
 * the two servers start their households at different revisions.
 */
async function conversation(browsers: Browsers) {
  const { alex, jordan, newcomer } = browsers;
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
  const changes = (changeSet: ChangeSet | null) =>
    changeSet && {
      operationId: changeSet.operationId,
      revision: relative(changeSet.revision),
      before: rows(changeSet.before),
      after: rows(changeSet.after),
    };
  const pulled = async (who: SyncTransport, since: number | null) => {
    const page = await who.pull({
      since: since === null ? null : since + start,
      clientBuild: build,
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
  // As JSON, so a field left out and a field sent as undefined are the same
  // answer.
  return JSON.parse(JSON.stringify(said)) as Record<string, unknown>;
}

void test("the fake server the component tests use answers a browser exactly as the real server does", async () => {
  const run = randomUUID();
  const people = {
    alex: `contract-alex-${run}`,
    jordan: `contract-jordan-${run}`,
    newcomer: `contract-newcomer-${run}`,
  };
  const real = await conversation(await realBrowsers(people));
  const fake = await conversation(fakeBrowsers(people));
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
    },
  );
});
