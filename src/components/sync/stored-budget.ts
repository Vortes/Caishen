import { openPersistence } from "./indexed-db";
import type { Persistence, StoredBudget } from "./persistence";

// A person's stored rows, read ahead of the budget client that will show
// them, so they are in memory by the time it exists. The shell's document
// starts the read itself (EarlyReadScript); a page that came without one
// reads here, when the app's code loads.

declare global {
  interface Window {
    /** Left by EarlyReadScript for the person it found remembered. */
    __caishenEarlyRead?: {
      userId: string;
      /** The rows, or null when none can be read. */
      stored: Promise<StoredBudget | null>;
    };
  }
}

export type StoredBudgetRead = {
  readonly userId: string;
  readonly persistence: Promise<Persistence>;
  /** The rows, or null when storage holds none. */
  readonly stored: Promise<StoredBudget | null>;
  /** The same once read; undefined until then. */
  current(): StoredBudget | null | undefined;
  /** Closes the storage, for a read no budget client took over. */
  discard(): void;
};

export function readStoredBudget(
  userId: string,
  build: string,
): StoredBudgetRead {
  const persistence = openPersistence(userId, build);
  // One page load, one early read.
  const early = window.__caishenEarlyRead;
  delete window.__caishenEarlyRead;
  let current: StoredBudget | null | undefined;
  const stored = (
    early?.userId === userId
      ? early.stored
      : persistence
          .then((storage) => storage.load())
          // Storage only saves a download; the client pulls everything.
          .catch(() => null)
  ).then((rows) => (current = rows));
  return {
    userId,
    persistence,
    stored,
    current: () => current,
    discard: () => void persistence.then((storage) => storage.close()),
  };
}
