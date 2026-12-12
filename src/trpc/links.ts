import {
  httpBatchLink,
  httpBatchStreamLink,
  httpLink,
  splitLink,
  type TRPCLink,
} from "@trpc/client";
import { observable } from "@trpc/server/observable";
import SuperJSON from "superjson";
import type { BudgetStartup } from "~/components/sync/startup";
import { RevisionSignal } from "~/components/sync/revision-signal";
import type { AppRouter } from "~/server/api/root";
import {
  CLIENT_FORMAT,
  CLIENT_FORMAT_HEADER,
  VIEWER_HEADER,
} from "~/domain/client-format";

// How the browser talks to the API. The sync layer's calls go one request
// each, so the household revision header (ADR 0006) on each answer is that
// call's own. Other writes are batched without streaming, so their answers
// still carry the header; queries are batched and streamed, which sends
// headers before any procedure ran, so they carry none.

const REVISION_HEADER = "x-caishen-revision";

/** Every household revision a response reported, for the budget client. */
export const serverRevisions = new RevisionSignal();

function reportRevision(meta: unknown) {
  const response = (meta as { response?: unknown } | undefined)?.response;
  if (!(response instanceof Response)) return;
  const revision = Number(response.headers.get(REVISION_HEADER) ?? NaN);
  if (Number.isSafeInteger(revision) && revision >= 0)
    serverRevisions.emit({ revision });
}

// Reports the revision on answers and refusals alike: a refusal can come
// from changes this browser hasn't pulled yet. A pull's own answer is left
// out: the pull brings what it reports, and a failed one is retried on its
// own schedule, never again at once. The overview starts alongside the
// pull and used to be streamed without a revision. Keep it from triggering
// a second pull while the first is in flight.
const revisionLink: TRPCLink<AppRouter> =
  () =>
  ({ next, op }) =>
    observable((observer) => {
      const report = op.path !== "sync.pull" && op.path !== "budget.overview";
      return next(op).subscribe({
        next(value) {
          if (report) reportRevision(value.context);
          observer.next(value);
        },
        error(error) {
          if (report) reportRevision(error.meta);
          observer.error(error);
        },
        complete() {
          observer.complete();
        },
      });
    });

// The two initial queries need stable individual URLs even if another
// component asks for data in the same tick.
const singlePaths = new Set(["budget.execute", "sync.pull", "budget.overview"]);

export function appLinks({
  url,
  fetch = globalThis.fetch,
  userId,
  startup,
  ready,
}: {
  url: string;
  userId?: string | null;
  startup?: BudgetStartup;
  /** A local budget can render before Clerk confirms who may use the API. */
  ready?: () => Promise<void>;
  fetch?: typeof globalThis.fetch;
}): TRPCLink<AppRouter>[] {
  if (
    startup &&
    userId !== undefined &&
    (!userId || (startup.userId && startup.userId !== userId))
  ) {
    startup.responses.clear();
    delete startup.stored;
    delete startup.current;
  }
  const options = {
    transformer: SuperJSON,
    url,
    fetch,
    headers: async () => {
      if (ready) await ready();
      return {
        "x-trpc-source": "nextjs-react",
        ...(userId && { [VIEWER_HEADER]: userId }),
        [CLIENT_FORMAT_HEADER]: String(CLIENT_FORMAT),
      };
    },
  };
  return [
    revisionLink,
    splitLink({
      condition: (op) => singlePaths.has(op.path),
      true: httpLink({
        ...options,
        fetch: async (address, init) => {
          if (
            startup &&
            userId &&
            init?.method === "GET" &&
            typeof address === "string"
          ) {
            const pending = startup.responses.get(address);
            if (pending) {
              startup.responses.delete(address);
              const response = await pending;
              if (response?.headers.get(VIEWER_HEADER) === userId)
                return response;
            }
          }
          return fetch(address, init);
        },
      }),
      false: splitLink({
        condition: (op) => op.type === "mutation",
        true: httpBatchLink(options),
        false: httpBatchStreamLink(options),
      }),
    }),
  ];
}
