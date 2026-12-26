import { z } from "zod";
import { CLIENT_FORMAT } from "~/domain/client-format";
import { rowDataSchemas } from "~/domain/row-schemas";
import { tableNames, type WireRow } from "~/domain/rows";
import type { BudgetStore } from "./budget-store";
import type { RevisionHint, RevisionSignal } from "./revision-signal";

// The signed-in user's tabs tell each other what the server confirmed.
// Each tab keeps its own pending commands and undo history; a tab that hears
// of the next revision applies its change set, and one further behind pulls.

export const tabChannelName = (userId: string) =>
  `caishen:${CLIENT_FORMAT}:${userId}`;

type TabMessage = Required<Pick<RevisionHint, "revision">> &
  Pick<RevisionHint, "changeSet">;

const revision = z.number().int().nonnegative();
const tabMessage = z.object({ revision, changeSet: z.unknown() });
const tabRow = z
  .object({
    table: z.enum(tableNames),
    id: z.string(),
    revision,
    deleted: z.boolean(),
    data: z.unknown(),
  })
  .refine((row): row is WireRow =>
    row.deleted
      ? row.data === null
      : rowDataSchemas[row.table].safeParse(row.data).success,
  );
const tabChange = z
  .object({
    revision,
    operationId: z.string(),
    before: z.array(tabRow),
    after: z.array(tabRow),
  })
  .refine(
    ({ revision, before, after }) =>
      before.length === after.length &&
      after.every(
        (row, i) =>
          row.revision === revision &&
          row.id === before[i]?.id &&
          row.table === before[i]?.table,
      ),
  );

export function connectTabs(
  store: BudgetStore,
  signal: RevisionSignal,
  channel: BroadcastChannel,
): () => void {
  const unsubscribe = store.onCommit((commit) => {
    if (commit.source !== "server") return;
    const message: TabMessage = {
      revision: commit.revision,
      changeSet: commit.changeSet,
    };
    channel.postMessage(message);
  });
  const receive = (event: MessageEvent<unknown>) => {
    const message = tabMessage.safeParse(event.data);
    if (!message.success) return;
    const { revision, changeSet } = message.data;
    const change =
      changeSet === undefined ? undefined : tabChange.safeParse(changeSet);
    if (change?.success && change.data.revision === revision)
      signal.emit({ revision, changeSet: change.data });
    else signal.emit({ revision });
  };
  channel.addEventListener("message", receive);
  return () => {
    unsubscribe();
    channel.removeEventListener("message", receive);
    channel.close();
  };
}
