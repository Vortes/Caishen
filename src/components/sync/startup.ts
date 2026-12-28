import {
  CLIENT_FORMAT,
  CLIENT_FORMAT_HEADER,
  VIEWER_HEADER,
} from "~/domain/client-format";

import { DATABASE_PREFIX, openRows, readRows } from "./stored-budget";
import type { StoredBudget } from "./persistence";

async function readEarly(userId: string) {
  if (typeof indexedDB === "undefined") return null;
  const db = await openRows(userId);
  try {
    return await readRows(db);
  } finally {
    db.close();
  }
}

// A browser from before we remembered the viewer may still hold rows.
// Leave its first request to the client, which will know the revision.
async function hasBudget() {
  if (typeof indexedDB === "undefined" || !indexedDB.databases) return false;
  const databases = await indexedDB.databases().catch(() => []);
  return databases.some(({ name }) => name?.startsWith(DATABASE_PREFIX));
}

export type BudgetStartup = {
  userId?: string;
  responses: Map<string, Promise<Response | undefined>>;
  stored?: Promise<StoredBudget | null>;
  current?: StoredBudget;
};

// Start the Plan's normal queries while the browser downloads React.
// tRPC still decodes the exact responses, including errors and retries.
export function startBudget({
  userId,
  clientBuild,
  overview,
  url,
  fetch,
}: {
  userId?: string;
  url: string;
  clientBuild: string;
  overview?: string;
  fetch: typeof globalThis.fetch;
}): BudgetStartup {
  const stored = userId ? readEarly(userId).catch(() => null) : undefined;
  const responses: BudgetStartup["responses"] = new Map();
  const request = (address: string) =>
    fetch(address, {
      cache: "no-store",
      headers: {
        [CLIENT_FORMAT_HEADER]: String(CLIENT_FORMAT),
        "x-trpc-source": "caishen-start",
        ...(userId && { [VIEWER_HEADER]: userId }),
      },
    }).catch(() => undefined);

  // With saved rows the normal client asks for the delta and the overview
  // once Clerk has confirmed the remembered viewer.
  const saved = stored ?? hasBudget();
  const queue = (address: string) =>
    responses.set(
      address,
      saved.then((rows) => (rows ? undefined : request(address))),
    );
  const input = JSON.stringify({ json: { since: null, clientBuild } });
  queue(url + "/sync.pull?input=" + encodeURIComponent(input));
  if (overview)
    queue(url + "/budget.overview?input=" + encodeURIComponent(overview));
  const startup: BudgetStartup = { userId, stored, responses };
  void stored?.then((rows) => {
    if (rows && startup.stored) startup.current = rows;
  });
  return startup;
}

export type BudgetScript = HTMLScriptElement & { budget?: BudgetStartup };

// Only the initial document runs the script. In-app navigation, including
// sign-in, always has the ordinary storage and transport paths available.
export function documentBudget() {
  if (typeof document === "undefined") return;
  return (document.getElementById("budget-start") as BudgetScript | null)
    ?.budget;
}
