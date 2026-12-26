import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertE2EClerk, e2eEnvironment } from "./environment";

export const recoveryDirectory = ".e2e-recovery";
type Environment = Record<string, string | undefined>;

function recoveryTarget(env: Environment, temporary: boolean) {
  const databases = temporary
    ? []
    : [env.DATABASE_URL, env.DATABASE_URL_UNPOOLED].map((value) => {
        if (!value) throw new Error("Missing E2E database URL.");
        const url = new URL(value);
        return [
          url.host,
          url.pathname,
          url.searchParams.get("schema"),
          url.searchParams.get("host"),
          url.searchParams.get("options"),
        ];
      });
  return createHash("sha256")
    .update(JSON.stringify([env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, databases]))
    .digest("hex");
}

const recordSchema = z.object({
  target: z.string(),
  temporary: z.boolean(),
  runId: z.string().uuid(),
  pid: z.number().int().positive(),
  identities: z.array(
    z.object({ email: z.string().email(), userId: z.string().optional() }),
  ),
});
type RunRecord = z.infer<typeof recordSchema>;

// A recovery record, not a credential file. Keep it outside .next so a build
// cannot erase the evidence needed to clean up an interrupted run.
export class RunJournal {
  private constructor(
    private directory: string,
    private record: RunRecord,
    readonly databaseDiscarded = false,
  ) {}

  static async create(
    directory = recoveryDirectory,
    env: Environment = process.env,
  ) {
    const db = new URL(env.DATABASE_URL!);
    const temporary =
      db.hostname === "127.0.0.1" &&
      db.host === env.CAISHEN_E2E_TEMPORARY_POSTGRES &&
      env.DATABASE_URL === env.DATABASE_URL_UNPOOLED;
    const journal = new RunJournal(directory, {
      target: recoveryTarget(env, temporary),
      temporary,
      runId: randomUUID(),
      pid: process.pid,
      identities: [],
    });
    await journal.save();
    return journal;
  }

  static async open(
    directory: string,
    runId: string,
    env: Environment = process.env,
  ) {
    z.string().uuid().parse(runId);
    const stored: unknown = JSON.parse(
      await readFile(join(directory, `${runId}.json`), "utf8"),
    );
    if (stored && typeof stored === "object" && !("target" in stored))
      throw new Error(
        "This E2E journal has no recorded target. Verify the original database and Clerk instance manually before cleanup.",
      );
    const record = recordSchema.parse(stored);
    if (
      record.runId !== runId ||
      record.identities.some(
        ({ email }) =>
          !email.startsWith(`caishen-e2e-${runId}-`) ||
          !email.endsWith("+clerk_test@example.com"),
      )
    )
      throw new Error("Invalid E2E recovery ownership record.");
    if (record.temporary) assertE2EClerk(env);
    else e2eEnvironment(env);
    if (record.target !== recoveryTarget(env, record.temporary))
      throw new Error(
        "E2E recovery target does not match the recorded database and Clerk instance.",
      );
    // The worker still checks and cleans its own live temporary database.
    // Only the later CLI recovery can assume that database was discarded.
    return new RunJournal(directory, record, record.temporary);
  }

  get runId() {
    return this.record.runId;
  }
  get pid() {
    return this.record.pid;
  }
  get identities() {
    return this.record.identities;
  }
  get userIds() {
    return this.record.identities.flatMap(({ userId }) =>
      userId ? [userId] : [],
    );
  }
  private get path() {
    return join(this.directory, `${this.runId}.json`);
  }

  private async save() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(this.record), {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temporary, this.path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async reserveIdentity() {
    const email = `caishen-e2e-${this.runId}-${this.record.identities.length.toString(36)}+clerk_test@example.com`;
    this.record.identities.push({ email });
    await this.save();
    return email;
  }

  async recordIdentity(email: string, userId: string) {
    const entry = this.record.identities.find(
      (identity) => identity.email === email,
    );
    if (!entry || (entry.userId && entry.userId !== userId))
      throw new Error("E2E identity does not match its reservation.");
    entry.userId = userId;
    await this.save();
  }

  async complete() {
    await rm(this.path);
  }
}

export type CleanupServices = {
  findIdentity: (
    email: string,
  ) => Promise<{ id: string; email: string; runId: unknown }[]>;
  assertOwnedData: (userId: string) => Promise<void>;
  deleteIdentity: (userId: string) => Promise<void>;
  clearData: (userId: string) => Promise<void>;
};

export async function cleanupRun(
  journal: RunJournal,
  services: CleanupServices,
) {
  const failures: unknown[] = [];
  for (const entry of journal.identities) {
    try {
      const found = await services.findIdentity(entry.email);
      if (found.length > 1)
        throw new Error("Ambiguous E2E identity ownership.");
      const identity = found[0];
      if (!identity && !entry.userId)
        throw new Error(
          "Identity creation is unresolved; retain its reservation for recovery.",
        );
      if (identity) {
        if (
          identity.email !== entry.email ||
          identity.runId !== journal.runId ||
          (entry.userId && entry.userId !== identity.id)
        )
          throw new Error("Refusing to delete an unowned E2E identity.");
        // Persist ownership before deleting Clerk; a later retry must still be
        // able to remove database records after that identity has disappeared.
        await journal.recordIdentity(entry.email, identity.id);
        if (!journal.databaseDiscarded)
          await services.assertOwnedData(identity.id);
        await services.deleteIdentity(identity.id);
      }
      if (entry.userId && !journal.databaseDiscarded) {
        await services.assertOwnedData(entry.userId);
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await services.clearData(entry.userId);
            break;
          } catch (error) {
            // Concurrent Clerk webhooks can invalidate a serializable cleanup.
            // P2034 guarantees rollback; retry the whole transaction only.
            if (
              attempt === 2 ||
              !(error instanceof Error) ||
              !("code" in error) ||
              error.code !== "P2034"
            )
              throw error;
            await delay((attempt + 1) * 200);
          }
        }
      }
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      `E2E cleanup incomplete. Recover run ${journal.runId}; its journal was retained.`,
    );
  await journal.complete();
}
