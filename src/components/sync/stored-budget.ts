import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { CLIENT_FORMAT } from "~/domain/client-format";
import type { WireRow } from "~/domain/rows";
import type { StoredBudget } from "./persistence";

/** Raised when stored rows can no longer be read as they are: they are dropped. */
export const STORE_SCHEMA_VERSION = 1;
export const DATABASE_PREFIX = "caishen:";

type Meta = { revision: number; storeSchemaVersion: number; build: string };

export interface BudgetDatabase extends DBSchema {
  rows: { key: [string, string]; value: WireRow };
  meta: { key: "meta"; value: Meta };
}

export const budgetDatabaseName = (userId: string) =>
  `${DATABASE_PREFIX}${CLIENT_FORMAT}:${userId}`;

export function openRows(userId: string) {
  return openDB<BudgetDatabase>(budgetDatabaseName(userId), 1, {
    upgrade(database) {
      database.createObjectStore("rows", { keyPath: ["table", "id"] });
      database.createObjectStore("meta");
    },
  });
}

// Read the revision and all its rows in the same transaction.
export async function readRows(
  db: IDBPDatabase<BudgetDatabase>,
): Promise<StoredBudget | null> {
  const tx = db.transaction(["rows", "meta"], "readwrite");
  const meta = await tx.objectStore("meta").get("meta");
  if (meta?.storeSchemaVersion !== STORE_SCHEMA_VERSION) {
    await Promise.all([
      tx.objectStore("rows").clear(),
      tx.objectStore("meta").clear(),
      tx.done,
    ]);
    return null;
  }
  const rows = await tx.objectStore("rows").getAll();
  await tx.done;
  return { revision: meta.revision, rows };
}
