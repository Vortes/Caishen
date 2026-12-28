import { deleteDB, unwrap, wrap, type IDBPDatabase } from "idb";
import {
  openRows,
  readRows,
  DATABASE_PREFIX,
  STORE_SCHEMA_VERSION,
  type BudgetDatabase,
} from "./stored-budget";
import { rowsIn } from "~/domain/change-sets";
import { CLIENT_FORMAT } from "~/domain/client-format";
import type { Commit } from "./budget-store";
import {
  MemoryPersistence,
  type Persistence,
  type StoredBudget,
} from "./persistence";

// The confirmed rows kept in IndexedDB, one database per signed-in user
// (`caishen:{format}:{userId}`), shared by compatible tabs. Each commit is one
// transaction and is skipped when storage already holds its revision or a
// newer one, so tabs never move it backward and need no leader.

const ROWS_PER_BATCH = 500;
const knownDatabases = new Set<string>();

function userDatabaseNames(userId: string) {
  return [
    `${DATABASE_PREFIX}${userId}`,
    ...Array.from(
      { length: CLIENT_FORMAT },
      (_, index) => `${DATABASE_PREFIX}${index + 1}:${userId}`,
    ),
  ];
}

export class IndexedDbPersistence implements Persistence {
  private closed = false;

  private constructor(private readonly db: IDBPDatabase<BudgetDatabase>) {
    // Another tab is deleting this database (sign-out): let it.
    db.addEventListener("versionchange", () => this.close());
  }

  static async open(userId: string): Promise<IndexedDbPersistence> {
    for (const name of userDatabaseNames(userId)) knownDatabases.add(name);
    const db = await openRows(userId);
    return new IndexedDbPersistence(db);
  }

  async load(): Promise<StoredBudget | null> {
    if (this.closed) return null;
    return readRows(this.db);
  }

  async write(commit: Commit): Promise<void> {
    if (this.closed) return;
    const tx = this.db.transaction(["rows", "meta"], "readwrite");
    const meta = tx.objectStore("meta");
    const write = meta.get("meta").then(async (held) => {
      const current = held?.storeSchemaVersion === STORE_SCHEMA_VERSION;
      if (current && commit.revision <= held.revision) return;

      // Rows changed since the stored revision may be missing from a commit
      // that applies on top of a newer one, so storage behind it takes all.
      const whole =
        !current || commit.since === null || held.revision < commit.since;

      const changes = whole ? rowsIn(commit.snapshot) : commit.rows;
      // Native request failures abort the transaction, so tx.done covers
      // every row without allocating a promise and listeners for each put.
      const rows = unwrap(tx.objectStore("rows"));
      try {
        if (whole) rows.clear();
        for (let start = 0; start < changes.length; start += ROWS_PER_BATCH) {
          const end = Math.min(start + ROWS_PER_BATCH, changes.length);
          const first = rows.put(changes[start]!);
          for (let i = start + 1; i < end; i++) rows.put(changes[i]!);

          // Yield to the browser while the rest of this batch is in flight.
          // An IDB request resumes us inside the same active transaction.
          if (end < changes.length) await wrap(first);
        }
        return meta.put(
          {
            revision: commit.revision,
            storeSchemaVersion: STORE_SCHEMA_VERSION,
          },
          "meta",
        );
      } catch (error) {
        // A synchronous failure (e.g. cloning a row) leaves earlier puts queued.
        if (!tx.error) tx.abort();
        throw error;
      }
    });
    await Promise.all([write, tx.done]);
  }

  async clear(): Promise<void> {
    if (this.closed) return;
    const tx = this.db.transaction(["rows", "meta"], "readwrite");
    await Promise.all([
      tx.objectStore("rows").clear(),
      tx.objectStore("meta").clear(),
      tx.done,
    ]);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

/**
 * The signed-in user's storage, after removing any other user's: a browser
 * keeps one person's budget at a time. Falls back to memory where
 * IndexedDB is missing or refuses to open (some private windows).
 */
export async function openPersistence(userId: string): Promise<Persistence> {
  if (typeof indexedDB === "undefined") return new MemoryPersistence();
  try {
    await deleteStoredBudgets({ except: userId });
    return await IndexedDbPersistence.open(userId);
  } catch (error) {
    console.error(
      "Budget storage is unavailable; keeping rows in memory",
      error,
    );
    return new MemoryPersistence();
  }
}

/**
 * Deletes stored budgets on sign-out (every one) or a change of user (all
 * but the new user's). Browsers that can't list databases delete the named
 * user's only.
 */
export async function deleteStoredBudgets({
  except,
  userId,
}: { except?: string; userId?: string } = {}): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const names = new Set(knownDatabases);
  if (userId) for (const name of userDatabaseNames(userId)) names.add(name);
  if ("databases" in indexedDB)
    for (const database of await indexedDB.databases())
      if (database.name?.startsWith(DATABASE_PREFIX)) names.add(database.name);
  if (except) {
    for (const name of names) {
      const owner = name.slice(DATABASE_PREFIX.length).replace(/^\d+:/, "");
      if (owner === except) names.delete(name);
    }
  }
  await Promise.all([...names].map((name) => deleteDB(name)));
  for (const name of names) knownDatabases.delete(name);
}
