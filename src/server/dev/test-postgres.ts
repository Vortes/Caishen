import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";

/**
 * Starts a freshly migrated database on the production Postgres version.
 * The server and its data live only for this call.
 */
export async function withTestPostgres<Result>(
  body: (databaseUrl: string) => Promise<Result>,
) {
  // Kept quiet unless the server fails to start: tests provoke errors on
  // purpose, and Postgres logs each one.
  const serverLog: string[] = [];
  const record = (message: unknown) => {
    serverLog.push(
      message instanceof Error ? message.message : String(message),
    );
  };
  // The server listens only on this machine, and only this run knows the
  // password.
  const credentials = {
    user: "postgres",
    password: randomBytes(16).toString("hex"),
  };
  const database = "caishen_test";
  const port = await freePort();
  const databaseDir = await mkdtemp(join(tmpdir(), "caishen-test-db-"));
  const server = new EmbeddedPostgres({
    ...credentials,
    port,
    databaseDir,
    // Deletes the data directory when the server stops, including when this
    // process is interrupted.
    persistent: false,
    // CI installs with --ignore-scripts, which skips the step that restores
    // the binaries' library links.
    autoRehydrateSymlinks: true,
    onLog: record,
    onError: record,
  });
  const databaseUrl = `postgresql://${credentials.user}:${credentials.password}@127.0.0.1:${port}/${database}`;

  let started = false;
  try {
    try {
      await server.initialise();
      await server.start();
      started = true;
      await server.createDatabase(database);
    } catch (error) {
      console.error(serverLog.join("\n"));
      // The server rejects with nothing when Postgres exits during startup.
      if (error === undefined)
        throw new Error("Postgres exited before it accepted connections.");
      throw error;
    }
    await promisify(execFile)(process.execPath, ["--run", "db:migrate"], {
      env: {
        ...process.env,
        CAISHEN_TEST_POSTGRES: "1",
        DATABASE_URL: databaseUrl,
        DATABASE_URL_UNPOOLED: databaseUrl,
      },
    }).catch((error: { stdout?: string; stderr?: string }) => {
      console.error(`${error.stdout ?? ""}${error.stderr ?? ""}`);
      throw new Error("The migrations did not apply to the test database.");
    });
    return await body(databaseUrl);
  } finally {
    // Stopping waits for Postgres to exit. One that never started has no exit
    // to wait for, and leaves only its data behind.
    if (started) await server.stop();
    else await rm(databaseDir, { recursive: true, force: true });
  }
}

/**
 * Runs a command to completion on this terminal; resolves its exit code.
 * Stopping this process stops the command and everything it started, even
 * a test that hangs.
 */
export function run(
  command: string,
  args: string[],
  env: Record<string, string>,
) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(command, args, {
      // Its own process group, so one signal reaches every process under
      // it. A background group that reads the terminal is suspended, so it
      // gets no input.
      detached: true,
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, ...env },
    });
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch (error) {
        const code =
          error instanceof Error && "code" in error ? error.code : undefined;
        if (code !== "ESRCH")
          console.error("Could not signal the test process group", {
            signal,
            code,
          });
      }
    };
    // The terminal's interrupt reaches this process's group, not the
    // command's, so it is passed on.
    const passedOn = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map(
      (signal) => {
        const passOn = () => signalGroup(signal);
        process.on(signal, passOn);
        return [signal, passOn] as const;
      },
    );
    const endGroup = () => signalGroup("SIGKILL");
    process.once("exit", endGroup);
    child.once("error", reject).once("close", (code) => {
      for (const [signal, passOn] of passedOn) process.off(signal, passOn);
      // Whatever the command left running goes with it.
      endGroup();
      process.off("exit", endGroup);
      resolve(code ?? 1);
    });
  });
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}
