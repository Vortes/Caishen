import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { PrismaClient } from "../../src/generated/prisma/index.js";
import { RunJournal, cleanupRun, type CleanupServices } from "../e2e/cleanup";
import { cleanupServices } from "../e2e/cleanup-clients";

void test("cleanup waits for Clerk's retry window before looking up the identity again", async (t) => {
  const email = "cleanup+clerk_test@example.com";
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("/users/count"))
      return Response.json({ object: "total_count", total_count: 1 });
    if (Date.now() < 2000)
      return Response.json(
        { errors: [{ code: "too_many_requests", message: "Rate limited" }] },
        { status: 429, headers: { "Retry-After": "2" } },
      );
    return Response.json([
      {
        object: "user",
        id: "user_owned",
        email_addresses: [{ email_address: email, linked_to: [] }],
        private_metadata: { caishenE2ERun: "this-run" },
      },
    ]);
  });
  // Clerk captures fetch when the SDK loads.
  const { createClerkClient } = await import("@clerk/backend");
  const auth = createClerkClient({
    apiUrl: "https://clerk.invalid",
    secretKey: "sk_test_fixture",
  });
  const services = cleanupServices(auth, new PrismaClient(), () => [
    "user_owned",
  ]);
  const [found] = await Promise.all([
    services.findIdentity(email),
    setImmediate().then(() => t.mock.timers.runAll()),
  ]);
  assert.equal(Date.now(), 2000);
  assert.deepEqual(found, [{ id: "user_owned", email, runId: "this-run" }]);
});

const clerk = {
  CLERK_SECRET_KEY: "sk_test_secret",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fixture",
};
const database = "postgresql://postgres:fakepassword@127.0.0.1:5432/budget";
const development = {
  ...clerk,
  DATABASE_URL: database,
  DATABASE_URL_UNPOOLED: database,
};

void test("recovery refuses a different persistent database without storing credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
  try {
    const journal = await RunJournal.create(directory, development);
    await journal.reserveIdentity();
    for (const different of [
      database.replace("5432", "5433"),
      database.replace("budget", "other"),
      database + "?schema=other",
    ])
      await assert.rejects(
        RunJournal.open(directory, journal.runId, {
          ...development,
          DATABASE_URL: different,
          DATABASE_URL_UNPOOLED: different,
        }),
        /does not match/,
      );
    const record = await readFile(
      join(directory, `${journal.runId}.json`),
      "utf8",
    );
    assert.doesNotMatch(record, /fakepassword|sk_test_secret/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("only recovery of a disposable run skips its discarded database", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
  try {
    const journal = await RunJournal.create(directory, {
      ...development,
      CAISHEN_E2E_TEMPORARY_POSTGRES: new URL(database).host,
    });
    const email = await journal.reserveIdentity();
    const calls: string[] = [];
    const services: CleanupServices = {
      findIdentity: async () => [
        { id: "user_temp", email, runId: journal.runId },
      ],
      assertOwnedData: async () => {
        calls.push("inspect");
        throw new Error("Database stopped");
      },
      deleteIdentity: async (id) => {
        calls.push(`delete:${id}`);
      },
      clearData: async () => {
        calls.push("clear");
      },
    };
    await assert.rejects(cleanupRun(journal, services), AggregateError);
    assert.deepEqual(calls, ["inspect"]);
    const recovered = await RunJournal.open(directory, journal.runId, clerk);
    await cleanupRun(recovered, services);
    assert.deepEqual(calls, ["inspect", "delete:user_temp"]);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("recovery retains old journals with no recorded database target", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
  try {
    const runId = "d8b2730e-b09b-4858-b47e-98e3a7baf180";
    const path = join(directory, `${runId}.json`);
    const original = JSON.stringify({ runId, pid: 123, identities: [] });
    await writeFile(path, original);
    await assert.rejects(
      RunJournal.open(directory, runId, development),
      /no recorded target/,
    );
    assert.equal(await readFile(path, "utf8"), original);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("cleanup recovers an identity created before its response was recorded", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
  try {
    const journal = await RunJournal.create(directory, development);
    const email = await journal.reserveIdentity();
    assert.ok(
      email.split("@")[0]!.length <= 64,
      "Clerk email local part must fit",
    );
    const removed: string[] = [];
    const services: CleanupServices = {
      findIdentity: async () => [
        { id: "user_orphan", email, runId: journal.runId },
      ],
      assertOwnedData: async () => undefined,
      deleteIdentity: async (id) => {
        removed.push(`identity:${id}`);
      },
      clearData: async (id) => {
        removed.push(`data:${id}`);
      },
    };
    // Reopen from disk, as a fresh maintenance process would after a crash.
    await cleanupRun(
      await RunJournal.open(directory, journal.runId, development),
      services,
    );
    assert.deepEqual(removed, ["identity:user_orphan", "data:user_orphan"]);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("failed identity deletion retains recovery data and still cleans the other identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
  try {
    const journal = await RunJournal.create(directory, development);
    const first = await journal.reserveIdentity();
    const second = await journal.reserveIdentity();
    const identities = new Map([
      [first, { id: "user_first", email: first, runId: journal.runId }],
      [second, { id: "user_second", email: second, runId: journal.runId }],
    ]);
    const cleared: string[] = [];
    let unavailable = true;
    const services: CleanupServices = {
      findIdentity: async (email) =>
        identities.has(email) ? [identities.get(email)!] : [],
      assertOwnedData: async () => undefined,
      deleteIdentity: async (id) => {
        if (id === "user_first" && unavailable)
          throw new Error("Clerk unavailable");
        identities.delete(id === "user_first" ? first : second);
      },
      clearData: async (id) => {
        cleared.push(id);
      },
    };
    await assert.rejects(cleanupRun(journal, services), AggregateError);
    assert.deepEqual(cleared, ["user_second"]);
    assert.deepEqual(await readdir(directory), [`${journal.runId}.json`]);
    unavailable = false;
    await cleanupRun(
      await RunJournal.open(directory, journal.runId, development),
      services,
    );
    assert.ok(cleared.includes("user_first"));
    assert.equal(identities.size, 0);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("database cleanup can resume after Clerk deletion has already succeeded", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
  try {
    const journal = await RunJournal.create(directory, development);
    const email = await journal.reserveIdentity();
    const deleted: string[] = [];
    let unavailable = true;
    const cleared: string[] = [];
    const services: CleanupServices = {
      findIdentity: async (address) =>
        address === email && !deleted.length
          ? [{ id: "user_retry", email, runId: journal.runId }]
          : [],
      assertOwnedData: async () => undefined,
      deleteIdentity: async (id) => {
        deleted.push(id);
      },
      clearData: async (id) => {
        if (unavailable) throw new Error("Database unavailable");
        cleared.push(id);
      },
    };
    await assert.rejects(cleanupRun(journal, services), AggregateError);
    assert.deepEqual(deleted, ["user_retry"]);
    unavailable = false;
    await cleanupRun(
      await RunJournal.open(directory, journal.runId, development),
      services,
    );
    assert.deepEqual(deleted, ["user_retry"]);
    assert.deepEqual(cleared, ["user_retry"]);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("cleanup refuses mismatched ownership and shared data before deleting an identity", async () => {
  for (const unsafe of [
    "metadata",
    "email",
    "id",
    "ambiguous",
    "shared-workspace",
  ]) {
    const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
    try {
      const journal = await RunJournal.create(directory, development);
      const email = await journal.reserveIdentity();
      await journal.recordIdentity(email, "user_owned");
      const removed: string[] = [];
      const identity = {
        id: unsafe === "id" ? "user_other" : "user_owned",
        email: unsafe === "email" ? "unrelated@example.com" : email,
        runId: unsafe === "metadata" ? "another-run" : journal.runId,
      };
      await assert.rejects(
        cleanupRun(journal, {
          findIdentity: async () =>
            unsafe === "ambiguous" ? [identity, identity] : [identity],
          assertOwnedData: async () => {
            if (unsafe === "shared-workspace")
              throw new Error("Unrelated workspace member");
          },
          deleteIdentity: async (id) => {
            removed.push(`identity:${id}`);
          },
          clearData: async (id) => {
            removed.push(`data:${id}`);
          },
        }),
        AggregateError,
      );
      assert.deepEqual(removed, [], unsafe);
      assert.deepEqual(await readdir(directory), [`${journal.runId}.json`]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

void test("an unresolved creation retains its reservation instead of assuming no identity was created", async () => {
  const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
  try {
    const journal = await RunJournal.create(directory, development);
    await journal.reserveIdentity();
    const calls: string[] = [];
    await assert.rejects(
      cleanupRun(journal, {
        findIdentity: async () => [],
        assertOwnedData: async () => {
          calls.push("inspect");
        },
        deleteIdentity: async () => {
          calls.push("delete");
        },
        clearData: async () => {
          calls.push("clear");
        },
      }),
      (error) => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.errors.length, 1);
        assert.match(
          String(error.errors[0]),
          /Identity creation is unresolved/,
        );
        return true;
      },
    );
    assert.deepEqual(calls, []);
    assert.deepEqual(await readdir(directory), [`${journal.runId}.json`]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("cleanup retries a rolled-back serialization conflict with a bounded attempt count", async () => {
  for (const conflicts of [1, 3]) {
    const directory = await mkdtemp(join(tmpdir(), "caishen-cleanup-"));
    try {
      const journal = await RunJournal.create(directory, development);
      const email = await journal.reserveIdentity();
      await journal.recordIdentity(email, "user_deleted");
      let attempts = 0;
      const result = cleanupRun(journal, {
        findIdentity: async () => [],
        assertOwnedData: async () => undefined,
        deleteIdentity: async () => {
          assert.fail("Identity already deleted");
        },
        clearData: async () => {
          attempts++;
          if (attempts <= conflicts)
            throw Object.assign(new Error("Transaction rolled back"), {
              code: "P2034",
            });
        },
      });
      if (conflicts === 1) {
        await result;
        assert.equal(attempts, 2);
        assert.deepEqual(await readdir(directory), []);
      } else {
        await assert.rejects(result, AggregateError);
        assert.equal(attempts, 3);
        assert.deepEqual(await readdir(directory), [`${journal.runId}.json`]);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
