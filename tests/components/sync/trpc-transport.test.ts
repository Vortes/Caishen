import { createTRPCClient } from "@trpc/client";
import { TRPCError } from "@trpc/server";
import SuperJSON from "superjson";
import { ZodError } from "zod";
import { expect, onTestFinished, test, vi } from "vitest";
import { startBudget } from "~/components/sync/startup";
import {
  browserOverviewInput,
  clientBuild,
  serverOperation,
  trpcTransport,
} from "~/components/sync/trpc-transport";
import { SyncError } from "~/components/sync/transport";
import { MINIMUM_CLIENT_FORMAT } from "~/domain/client-format";
import type { AppRouter } from "~/server/api/root";
import { appLinks, serverRevisions } from "~/trpc/links";
import { componentFetch, type Handlers } from "../component-server";
import { readyOverview } from "../ready-overview";
import { FakeServer, household } from "./fake-server";

function connect(handlers: Handlers = {}, fetch?: typeof globalThis.fetch) {
  const server = new FakeServer(household());
  const client = createTRPCClient<AppRouter>({
    links: appLinks({
      url: "http://component.invalid/api/trpc",
      fetch: fetch ?? componentFetch(server, "alex", handlers),
    }),
  });
  return { server, client, transport: trpcTransport(client) };
}

function observeRevisions() {
  const revisions: (number | undefined)[] = [];
  onTestFinished(
    serverRevisions.subscribe((hint) => revisions.push(hint.revision)),
  );
  return revisions;
}

const food = (id: string, amount: number) => ({
  type: "assign" as const,
  id,
  categoryId: "food",
  month: "2026-10",
  amount,
});

// A startup response from the signed-in API identifies the viewer even on a refusal.
function identifiedFetch(
  server: FakeServer,
  viewer: string,
  handlers?: Handlers,
): typeof fetch {
  const serve = componentFetch(server, viewer, handlers);
  return async (address, init) => {
    const response = await serve(address, init);
    response.headers.set("x-caishen-viewer", viewer);
    return response;
  };
}

test("a static Plan reuses the first download only for the viewer the server identified", async () => {
  const url = "http://component.invalid/api/trpc";
  const server = new FakeServer(household());
  for (const viewer of ["alex", "jordan", null]) {
    const startup = startBudget({
      url,
      clientBuild,
      fetch: viewer
        ? identifiedFetch(server, viewer)
        : componentFetch(server, "jordan"),
    });
    const fetch = vi.fn(componentFetch(server, "alex"));
    const client = createTRPCClient<AppRouter>({
      links: appLinks({ url, fetch, startup, userId: "alex" }),
    });
    const input = { since: null, clientBuild };
    const first = await trpcTransport(client).pull(input);
    expect(first.rows).toEqual(server.pull("alex", input).rows);
    expect(fetch).toHaveBeenCalledTimes(viewer === "alex" ? 0 : 1);
  }
});

test("remembering a viewer never authorizes an unmarked download", async () => {
  const url = "http://component.invalid/api/trpc";
  const server = new FakeServer(household());
  const startup = startBudget({
    userId: "alex",
    clientBuild,
    url,
    fetch: componentFetch(server, "jordan"),
  });
  const client = createTRPCClient<AppRouter>({
    links: appLinks({
      url,
      startup,
      userId: "alex",
      fetch: componentFetch(server, "alex"),
    }),
  });
  const input = { since: null, clientBuild };
  const result = await trpcTransport(client).pull(input);
  expect(result.rows).toEqual(server.pull("alex", input).rows);
});

test("a remembered account cannot send a pull when sign-in confirms someone else", async () => {
  const url = "http://component.invalid/api/trpc";
  const fetch = vi.fn(componentFetch(new FakeServer(household()), "jordan"));
  const client = createTRPCClient<AppRouter>({
    links: appLinks({
      url,
      fetch,
      userId: "alex",
      ready: () => Promise.reject(new Error("Signed in as another person")),
    }),
  });
  await expect(
    client.sync.pull.query({ since: 1, clientBuild }),
  ).rejects.toThrow("Signed in as another person");
  expect(fetch).not.toHaveBeenCalled();
});

test("the first pull uses the download already started for this browser exactly once", async () => {
  const url = "http://component.invalid/api/trpc";
  const fetch = vi.fn(identifiedFetch(new FakeServer(household()), "alex"));
  const startup = startBudget({ userId: "alex", clientBuild, url, fetch });
  // The app hasn't mounted or requested a pull yet.
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const client = createTRPCClient<AppRouter>({
    links: appLinks({ url, fetch, startup, userId: "alex" }),
  });
  const transport = trpcTransport(client);
  const first = await transport.pull({ since: null, clientBuild });
  expect(first.rows.length).toBeGreaterThan(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  await transport.pull({ since: null, clientBuild });
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("switching accounts discards the earlier download even if the first person returns", async () => {
  const url = "http://component.invalid/api/trpc";
  const server = new FakeServer(household());
  const fetch = vi.fn(identifiedFetch(server, "alex"));
  const startup = startBudget({ userId: "alex", clientBuild, url, fetch });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const pull = (userId: string) => {
    const client = createTRPCClient<AppRouter>({
      links: appLinks({
        url,
        userId,
        startup,
        fetch: componentFetch(server, userId),
      }),
    });
    return trpcTransport(client).pull({ since: null, clientBuild });
  };
  const other = await pull("jordan");
  expect(other.rows).toEqual(
    server.pull("jordan", { since: null, clientBuild }).rows,
  );
  server.act("alex", food("new", 1_000));
  expect((await pull("alex")).revision).toBe(1);
});

test("the first pull reports an early server refusal without repeating the request", async () => {
  const url = "http://component.invalid/api/trpc";
  const fetch = vi.fn(
    identifiedFetch(new FakeServer(household()), "alex", {
      "sync.pull": () => {
        throw new SyncError("noBudget", "Create a budget first.");
      },
    }),
  );
  const startup = startBudget({ userId: "alex", clientBuild, url, fetch });
  const client = createTRPCClient<AppRouter>({
    links: appLinks({ url, fetch, startup, userId: "alex" }),
  });
  await expect(
    trpcTransport(client).pull({ since: null, clientBuild }),
  ).rejects.toMatchObject({ kind: "noBudget" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("the bank overview starts alongside the first pull and reaches the app without another request", async () => {
  const url = "http://component.invalid/api/trpc";
  const server = new FakeServer(household());
  const overview = vi.fn(() => readyOverview());
  const fetch = vi.fn(
    identifiedFetch(server, "alex", { "budget.overview": overview }),
  );
  const startup = startBudget({
    userId: "alex",
    clientBuild,
    url,
    fetch,
    overview: SuperJSON.stringify({ omitOpeningSnapshots: true }),
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  const client = createTRPCClient<AppRouter>({
    links: appLinks({ url, fetch, startup, userId: "alex" }),
  });
  await expect(
    client.budget.overview.query(browserOverviewInput),
  ).resolves.toMatchObject({ status: "ready" });
  expect(overview).toHaveBeenCalledWith({ omitOpeningSnapshots: true }, server);
  const first = await trpcTransport(client).pull({ since: null, clientBuild });
  expect(first.rows.length).toBeGreaterThan(0);
  expect(fetch).toHaveBeenCalledTimes(2);
  await client.budget.overview.query(browserOverviewInput);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("the server reads this browser's build and turns away a build older than its minimum format", async () => {
  const { transport } = connect();
  await expect(
    transport.pull({ since: null, clientBuild }),
  ).resolves.toMatchObject({ revision: 0 });

  const stale = await transport
    .pull({ since: null, clientBuild: `${MINIMUM_CLIENT_FORMAT - 1}:older` })
    .catch((error: unknown) => error);
  expect(stale).toBeInstanceOf(SyncError);
  expect(stale).toMatchObject({
    kind: "staleClient",
    message: "Reload Caishen to get the latest version.",
  });
});

test("executes and pulls over the sync contract, and every answer reports the household revision", async () => {
  const revisions = observeRevisions();
  const { server, client, transport } = connect({
    "budget.cancelInvitation": () => {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This Caishen account is inactive.",
      });
    },
  });
  const pulled = await transport.pull({ since: null, clientBuild });
  expect(pulled).toMatchObject({ revision: 0, reset: false });
  expect(pulled.rows.length).toBeGreaterThan(0);

  const executed = await transport.execute({
    command: food("a1", 1_000),
    baseRevision: 0,
    clientId: "tab",
  });
  expect(executed).toMatchObject({ revision: 1, rebased: false });
  expect(executed.changeSet?.operationId).toBe("a1");
  expect(server.revision).toBe(1);

  // The partner saves; a later answer of any kind tells this browser,
  // refusals included. A pull's own answer says nothing more: the pull
  // brings what it reports, and one that failed is retried on its own
  // schedule, not again at once.
  server.act("jordan", food("j1", 500));
  await expect(client.budget.cancelInvitation.mutate()).rejects.toThrow(
    "This Caishen account is inactive.",
  );
  await transport.pull({ since: 2, clientBuild });
  expect(revisions).toEqual([1, 2]);
});

test("server refusals arrive with their kind and the revision they were decided at", async () => {
  const { server, transport } = connect();
  const refused = await transport
    .execute({
      command: { ...food("a1", 100), categoryId: "missing" },
      baseRevision: 0,
      clientId: "tab",
    })
    .catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(SyncError);
  expect(refused).toMatchObject({ kind: "rejected", revision: 0 });

  server.act("jordan", food("j1", 500));
  const conflict = await transport
    .execute({ command: food("a2", 100), baseRevision: 5, clientId: "tab" })
    .catch((error: unknown) => error);
  expect(conflict).toBeInstanceOf(SyncError);
  expect(conflict).toMatchObject({ kind: "conflict", revision: 1 });
});

test("any other failure is an unknown outcome, so the command is retried", async () => {
  const failing = connect({
    "budget.execute": () => {
      throw new Error("Database unavailable");
    },
  });
  const crashed = await failing.transport
    .execute({ command: food("a1", 100), baseRevision: 0, clientId: "tab" })
    .catch((error: unknown) => error);
  expect(crashed).toBeInstanceOf(Error);
  expect(crashed).not.toBeInstanceOf(SyncError);

  const offline = connect({}, () =>
    Promise.reject(new TypeError("Failed to fetch")),
  );
  const lost = await offline.transport
    .pull({ since: null, clientBuild })
    .catch((error: unknown) => error);
  expect(lost).toBeInstanceOf(Error);
  expect(lost).not.toBeInstanceOf(SyncError);
});

test("a server-only operation the server turned down is refused, not retried", async () => {
  const errors: Record<string, () => never> = {
    notFound: () => {
      throw new TRPCError({ code: "NOT_FOUND", message: "Import not found." });
    },
    precondition: () => {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Update your bank first.",
      });
    },
    unauthorized: () => {
      throw new TRPCError({ code: "UNAUTHORIZED" });
    },
    crashed: () => {
      throw new Error("Database unavailable");
    },
    busy: () => {
      throw new TRPCError({ code: "TOO_MANY_REQUESTS" });
    },
  };
  const outcomes: Record<string, unknown> = {};
  for (const [name, fail] of Object.entries(errors)) {
    const { client } = connect({ "budget.resolveImport": fail });
    outcomes[name] = await serverOperation(() =>
      client.budget.resolveImport.mutate({
        connectionId: "bank",
        logicalId: "import",
        expectedRevision: 0,
      }),
    ).catch((error: unknown) =>
      error instanceof SyncError ? error.kind : "unknown",
    );
  }
  expect(outcomes).toEqual({
    notFound: "rejected",
    precondition: "rejected",
    unauthorized: "signedOut",
    // A server that recovers can still save it.
    crashed: "unknown",
    busy: "unknown",
  });
});

const invalidInput = () =>
  new TRPCError({
    code: "BAD_REQUEST",
    message: JSON.stringify([{ path: ["command", "amount"] }]),
    cause: new ZodError([
      {
        code: "invalid_type",
        expected: "number",
        received: "string",
        path: ["command", "amount"],
        message: "Expected number, received string",
      },
    ]),
  });

test("a request the server can never accept is refused, and a lost sign-in stops syncing, for commands and pulls alike", async () => {
  const errors: Record<string, () => never> = {
    invalid: () => {
      throw invalidInput();
    },
    unreadable: () => {
      throw new TRPCError({ code: "PARSE_ERROR" });
    },
    signedOut: () => {
      throw new TRPCError({ code: "UNAUTHORIZED" });
    },
    inactive: () => {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This Caishen account is inactive.",
      });
    },
    crashed: () => {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    },
    maintenance: () => {
      throw new TRPCError({ code: "SERVICE_UNAVAILABLE" });
    },
    timedOut: () => {
      throw new TRPCError({ code: "TIMEOUT" });
    },
    busy: () => {
      throw new TRPCError({ code: "TOO_MANY_REQUESTS" });
    },
  };
  const outcome = (error: unknown) =>
    error instanceof SyncError ? `${error.kind}: ${error.message}` : "unknown";
  for (const call of ["execute", "pull"] as const) {
    const outcomes: Record<string, string> = {};
    for (const [name, fail] of Object.entries(errors)) {
      const { transport } = connect({
        [call === "execute" ? "budget.execute" : "sync.pull"]: fail,
      });
      outcomes[name] = await (
        call === "execute"
          ? transport.execute({
              command: food("a1", 100),
              baseRevision: 0,
              clientId: "tab",
            })
          : transport.pull({ since: null, clientBuild })
      ).then(() => "answered", outcome);
    }
    expect(outcomes, call).toEqual({
      invalid:
        "rejected: Caishen couldn’t read this change, so it wasn’t saved.",
      unreadable:
        "rejected: Caishen couldn’t read this change, so it wasn’t saved.",
      signedOut: "signedOut: Sign in to keep saving your changes.",
      inactive: "signedOut: This Caishen account is inactive.",
      crashed: "unknown",
      maintenance: "unknown",
      timedOut: "unknown",
      busy: "unknown",
    });
  }
});

test("someone without a budget is told so, not left retrying", async () => {
  const { server, transport } = connect();
  server.withoutBudget.add("alex");
  const refused = await transport
    .pull({ since: null, clientBuild })
    .catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(SyncError);
  expect(refused).toMatchObject({ kind: "noBudget" });
});

test("sync calls go alone so each answer carries the revision; other calls are batched and still report it", async () => {
  const server = new FakeServer(household());
  const requests: string[] = [];
  const served = componentFetch(server, "alex", {
    "budget.cancelInvitation": () => undefined,
    "budget.sync": () => ({
      imported: 0,
      updated: 0,
      revision: server.revision,
      changeSet: null,
      rebased: false,
    }),
  });
  const client = createTRPCClient<AppRouter>({
    links: appLinks({
      url: "http://component.invalid/api/trpc",
      fetch: (address, init) => {
        const url = new URL(
          address instanceof Request ? address.url : address.toString(),
        );
        requests.push(
          `${url.pathname.replace("/api/trpc/", "")}${url.searchParams.has("batch") ? " (batch)" : ""}`,
        );
        return served(address, init);
      },
    }),
  });
  const revisions = observeRevisions();
  const transport = trpcTransport(client);

  await Promise.all([
    transport.execute({
      command: food("a1", 100),
      baseRevision: 0,
      clientId: "tab",
    }),
    transport.pull({ since: null, clientBuild }),
  ]);
  expect(requests.sort()).toEqual(["budget.execute", "sync.pull"]);
  expect(revisions).toEqual([1]);

  requests.length = 0;
  server.act("jordan", food("j1", 500));
  await Promise.all([
    client.budget.cancelInvitation.mutate(),
    client.budget.sync.mutate(),
  ]);
  expect(requests).toEqual(["budget.cancelInvitation,budget.sync (batch)"]);
  expect(revisions).toEqual([1, 2, 2]);
});

// A Clerk session token lives about a minute and the browser renews it in
// the background; a tab that slept can send one that just expired.
function expiringSession(renewed: boolean | (() => Promise<boolean>)) {
  const session = {
    refreshes: 0,
    refresh: async () => {
      session.refreshes += 1;
      return typeof renewed === "function" ? renewed() : renewed;
    },
  };
  return session;
}

function signedOutUntil(attempts: { count: number }, accepts: number) {
  return () => {
    attempts.count += 1;
    if (attempts.count < accepts) throw new TRPCError({ code: "UNAUTHORIZED" });
  };
}

test("an expired session token is renewed and the call sent once more before syncing stops", async () => {
  const outcome = (error: unknown) =>
    error instanceof SyncError ? error.kind : "unknown";
  for (const call of ["execute", "pull"] as const) {
    const send = (transport: ReturnType<typeof trpcTransport>) =>
      call === "execute"
        ? transport.execute({
            command: food("a1", 100),
            baseRevision: 0,
            clientId: "tab",
          })
        : transport.pull({ since: null, clientBuild });
    const scenario = async (
      renewed: Parameters<typeof expiringSession>[0],
      accepts: number,
    ) => {
      const attempts = { count: 0 };
      const authorize = signedOutUntil(attempts, accepts);
      const { client } = connect({
        "budget.execute": (input, server) => {
          authorize();
          return server.execute("alex", input);
        },
        "sync.pull": (input, server) => {
          authorize();
          return server.pull("alex", input);
        },
      });
      const session = expiringSession(renewed);
      const result = await send(trpcTransport(client, session.refresh)).then(
        () => "answered",
        outcome,
      );
      return { result, sent: attempts.count, refreshes: session.refreshes };
    };

    expect(await scenario(true, 2), call).toEqual({
      result: "answered",
      sent: 2,
      refreshes: 1,
    });
    // Renewed, yet still turned away: signed out for real.
    expect(await scenario(true, 3), call).toEqual({
      result: "signedOut",
      sent: 2,
      refreshes: 1,
    });
    // No session left to renew.
    expect(await scenario(false, 2), call).toEqual({
      result: "signedOut",
      sent: 1,
      refreshes: 1,
    });
    // Couldn't reach Clerk: nothing is known yet, so it's retried later.
    expect(
      await scenario(() => Promise.reject(new TypeError("Failed to fetch")), 2),
      call,
    ).toEqual({ result: "unknown", sent: 1, refreshes: 1 });
  }
});

test("an account that may no longer use Caishen is not renewed", async () => {
  const { client } = connect({
    "sync.pull": () => {
      throw new TRPCError({ code: "FORBIDDEN", message: "Inactive." });
    },
  });
  const session = expiringSession(true);
  const refused = await trpcTransport(client, session.refresh)
    .pull({ since: null, clientBuild })
    .catch((error: unknown) => error);
  expect(refused).toMatchObject({ kind: "signedOut", message: "Inactive." });
  expect(session.refreshes).toBe(0);
});

test("a server-only operation sent with an expired session token is renewed and sent once more", async () => {
  const attempts = { count: 0 };
  const authorize = signedOutUntil(attempts, 2);
  const { client } = connect({
    "budget.resolveImport": () => {
      authorize();
      return { resolved: true, revision: 7, changeSet: null, rebased: false };
    },
  });
  const session = expiringSession(true);
  const result = await serverOperation(
    () =>
      client.budget.resolveImport.mutate({
        connectionId: "bank",
        logicalId: "import",
        expectedRevision: 0,
      }),
    session.refresh,
  );
  expect(result).toEqual({
    resolved: true,
    revision: 7,
    changeSet: null,
    rebased: false,
  });
  expect(attempts.count).toBe(2);
  expect(session.refreshes).toBe(1);
});
