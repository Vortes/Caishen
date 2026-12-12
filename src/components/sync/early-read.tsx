import { REMEMBERED_USER_KEY } from "~/components/auth/remembered-user";
import { budgetDatabaseName, STORE_SCHEMA_VERSION } from "./indexed-db";
import type { StoredBudget } from "./persistence";

// The first thing the shell's document does: start reading the remembered
// person's stored rows, as an inline script, before any of the app's code
// has arrived. The first IndexedDB request of a page load takes tens of
// milliseconds; here it runs while the scripts load, so the rows are in
// memory when React first renders and the plan shows in that render.
// readStoredBudget picks the result up.

type Config = {
  userKey: string;
  databasePrefix: string;
  schemaVersion: number;
};

// Runs from its own source text, so it can use nothing outside its body,
// and reads without changing anything: storage that is missing, or in a
// form this code can't read, is left for IndexedDbPersistence to deal with.
function earlyRead(config: Config) {
  let userId: string | null;
  try {
    userId = localStorage.getItem(config.userKey);
  } catch {
    return;
  }
  if (!userId || typeof indexedDB === "undefined") return;
  const name = config.databasePrefix + userId;
  const stored = new Promise<StoredBudget | null>((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(name, 1);
    } catch {
      resolve(null);
      return;
    }
    // Nothing is stored yet. Opening would create the database empty, and
    // IndexedDbPersistence would then find one without its stores.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => resolve(null);
    request.onsuccess = () => {
      const db = request.result;
      const done = (budget: StoredBudget | null) => {
        db.close();
        resolve(budget);
      };
      // Signing out deletes the database; never stand in its way.
      db.onversionchange = () => done(null);
      try {
        const tx = db.transaction(["rows", "meta"], "readonly");
        const meta = tx.objectStore("meta").get("meta");
        const rows = tx.objectStore("rows").getAll();
        tx.oncomplete = () => {
          const held = meta.result as
            { revision: number; storeSchemaVersion: number } | undefined;
          done(
            held?.storeSchemaVersion === config.schemaVersion
              ? {
                  revision: held.revision,
                  rows: rows.result as StoredBudget["rows"],
                }
              : null,
          );
        };
        tx.onabort = () => done(null);
      } catch {
        done(null);
      }
    };
  });
  window.__caishenEarlyRead = { userId, stored };
}

const config: Config = {
  userKey: REMEMBERED_USER_KEY,
  databasePrefix: budgetDatabaseName(""),
  schemaVersion: STORE_SCHEMA_VERSION,
};

export function EarlyReadScript() {
  return (
    <script
      dangerouslySetInnerHTML={{
        __html: `(${earlyRead.toString()})(${JSON.stringify(config)})`,
      }}
    />
  );
}
