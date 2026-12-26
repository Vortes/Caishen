// Only fixed commands run here. Never send a transcript or a model reply to a shell.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reproduce } from "./reproduce";

function install() {
  const cwd = mkdtempSync(join(tmpdir(), "caishen-lock-"));
  try {
    for (const path of ["package.json", "package-lock.json"])
      copyFileSync(path, join(cwd, path));
    const dryRun = (...args: string[]) => {
      const result = spawnSync(
        "npm",
        [...args, "--ignore-scripts", "--dry-run", "--no-fund", "--no-audit"],
        { cwd, encoding: "utf8", timeout: 120000 },
      );
      if (result.error) throw result.error;
      return result;
    };
    const old = dryRun(
      "exec",
      "--yes",
      "--package=npm@11.9.0",
      "--",
      "npm",
      "ci",
    );
    const current = dryRun("run", "setup:worktree", "--");
    return {
      id: "fresh-checkout-command",
      before:
        /Invalid: lock file's webpack@.*/.exec(old.stderr)?.[0] ??
        "npm 11.9.0 exit " + old.status,
      after: "setup:worktree dry run exit " + current.status,
      reproduced:
        old.status === 1 &&
        old.stderr.includes("EUSAGE") &&
        old.stderr.includes("lock file's webpack@"),
      recovered: current.status === 0,
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

for (const replay of [...reproduce(), install()]) {
  console.log(replay);
  if (!replay.reproduced || !replay.recovered) process.exitCode = 1;
}
