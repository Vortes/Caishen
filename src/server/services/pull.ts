import { z } from "zod";
import { rowIssues } from "~/domain/row-schemas";
import { tableNames, type WireRow } from "~/domain/rows";
import { MINIMUM_CLIENT_FORMAT } from "~/domain/client-format";
import { pullRows } from "~/server/storage/rows";
import { refusal, type Database, type RevisionObserver } from "./household";
import { addCounterpartyAccounts } from "./household-operations";
import { budgetMaintenance, reportUnreadable } from "./stored-data";

// sync.pull (ADR 0006): the rows a partner's browser holds, changed since
// the revision it has, paged at one revision.

/**
 * The oldest browser format the server still serves. A browser sends
 * `${format}:${build}` as its client build; one whose format is older is
 * told to reload (staleClient). Raise it when browsers that hold rows in
 * the old format could no longer read what the server sends.
 */
export { MINIMUM_CLIENT_FORMAT } from "~/domain/client-format";

export const PULL_PAGE_ROWS = 4_000;

export const pullInputSchema = z.object({
  since: z.number().int().nonnegative().nullable(),
  cursor: z.string().max(4_000).optional(),
  clientBuild: z.string().max(200),
});

const cursorSchema = z.object({
  workspaceId: z.string(),
  revision: z.number().int().nonnegative(),
  since: z.number().int().nonnegative().nullable(),
  after: z.object({ table: z.enum(tableNames), id: z.string() }),
});

const encode = (cursor: z.infer<typeof cursorSchema>) =>
  Buffer.from(JSON.stringify(cursor)).toString("base64url");

function decode(cursor: string) {
  try {
    return cursorSchema.parse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
  } catch {
    return null;
  }
}

function clientFormat(build: string) {
  const format = Number(/^(\d+):/.exec(build)?.[1]);
  return Number.isSafeInteger(format) ? format : 0;
}

export type PullResult = {
  revision: number;
  rows: WireRow[];
  nextCursor?: string;
  atCurrentRevision?: true;
  reset: boolean;
  confirmedOperationIds: string[];
};

/**
 * One page of a partner's pull. A page is one snapshot of the database, so
 * a pull of one page holds every row as it stood at its revision. Every
 * later page is read at the revision of the first, leaving out rows changed
 * after it; those come with the next pull. The browser starts over (reset)
 * when its revision is older than the household's last reset, or isn't one
 * of this household's.
 */
export async function pull(
  db: Database,
  viewerId: string,
  input: z.infer<typeof pullInputSchema>,
  observe?: RevisionObserver,
): Promise<PullResult> {
  if (clientFormat(input.clientBuild) < MINIMUM_CLIENT_FORMAT)
    throw refusal("staleClient", "Reload Caishen to get the latest version.");
  const cursor = input.cursor ? decode(input.cursor) : undefined;
  if (cursor === null)
    throw new Error("The pull can't continue; start it again.");
  const page = (since: number | null) =>
    pullRows(db, {
      viewerId,
      since,
      ...cursor,
      limit: PULL_PAGE_ROWS,
    });
  let read = await page(input.since);
  // Only a household stored before people existed needs a write and a
  // new snapshot. Never send the rows from before the conversion.
  if (read.household?.needsPeople) {
    await addCounterpartyAccounts(db, viewerId, observe);
    read = await page(input.since);
  }
  const reset =
    !cursor &&
    input.since !== null &&
    read.household !== undefined &&
    (input.since > read.household.revision ||
      input.since < read.household.resetRevision);
  if (reset) read = await page(null);
  const { household } = read;
  if (!household)
    throw refusal("noBudget", "Create your personal budget first.");
  observe?.(household.revision);
  if (household.needsPeople) throw budgetMaintenance();
  const revision = cursor?.revision ?? household.revision;
  const since = cursor ? cursor.since : reset ? null : input.since;
  const rows: WireRow[] = [];
  const unreadable = [];
  for (const row of read.rows) {
    const issues = "issues" in row ? row.issues : rowIssues(row);
    if (issues) unreadable.push({ table: row.table, id: row.id, issues });
    else rows.push(row as WireRow);
  }
  // Rows this code can't read never reach a browser.
  if (unreadable.length) {
    reportUnreadable(
      {
        record: "rows",
        workspaceId: household.workspaceId,
        userId: viewerId,
      },
      [
        {
          part: "pull",
          issues: unreadable.flatMap((row) =>
            row.issues.map((issue) => ({
              ...issue,
              path: [row.table, row.id, ...issue.path],
            })),
          ),
        },
      ],
    );
    throw budgetMaintenance();
  }
  return {
    revision,
    rows,
    ...(household.revision === cursor?.revision
      ? { atCurrentRevision: true }
      : {}),
    ...(read.next
      ? {
          nextCursor: encode({
            workspaceId: household.workspaceId,
            revision,
            since,
            after: read.next,
          }),
        }
      : {}),
    reset,
    confirmedOperationIds: household.confirmedOperationIds,
  };
}
