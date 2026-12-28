import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Replay = {
  id: string;
  before: string;
  after: string;
  reproduced: boolean;
  recovered: boolean;
};

export function reproduce(): Replay[] {
  const home = mkdtempSync(join(tmpdir(), "caishen-replay-"));
  try {
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      NODE_ENV: "test",
      PATH: process.env.PATH,
      LC_ALL: "C",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: "/dev/null",
      GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
    };
    const options = { env, encoding: "utf8" as const, timeout: 10_000 };
    const shell = (cwd: string, command: string) => {
      const result = spawnSync("zsh", ["-dfc", command], { ...options, cwd });
      if (result.error) throw result.error;
      return result;
    };
    const repo = join(home, "repo");
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { ...options, cwd }).trim();
    const remote = () =>
      git(home, "--git-dir=origin.git", "rev-parse", "refs/heads/docs/gallery");
    const author = ["-c", "user.name=Dev", "-c", "user.email=d@example.test"];
    git(home, "init", "-q", "--template=", "--bare", "origin.git");
    git(home, "init", "-q", "--template=", "-b", "docs/gallery", "repo");
    git(repo, "config", "user.useConfigOnly", "true");
    git(repo, "remote", "add", "origin", "../origin.git");
    git(repo, ...author, "commit", "-q", "--allow-empty", "-m", "Initial");
    const initial = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "gallery.md"), "Gallery\n");
    git(repo, "add", "gallery.md");

    const batch = shell(
      repo,
      `git commit -m Gallery
git push -u origin HEAD 2>&1 | tail -2
git log -1 --oneline`,
    );
    const stale = remote();
    git(repo, ...author, "commit", "-q", "-m", "Gallery");
    git(repo, "push", "-q", "origin", "HEAD");
    const head = git(repo, "rev-parse", "HEAD");
    const published = remote();
    const unquoted = shell(
      process.cwd(),
      "grep -rn 'partnerLedgerRows' src --include=*.ts --include=*.tsx",
    );
    const quoted = shell(
      process.cwd(),
      "rg --sort path -l -g '*.ts' -g '*.tsx' 'partnerLedgerRows' src",
    );
    const files = quoted.stdout.trim().split("\n");
    return [
      {
        id: "publish-staged-change",
        before: `${batch.stderr.split("\n")[0]}, batch exit ${batch.status}, remote ${stale.slice(0, 7)}`,
        after: `HEAD ${head.slice(0, 7)}, remote ${published.slice(0, 7)}`,
        reproduced:
          batch.status === 0 &&
          batch.stderr.includes("Author identity unknown") &&
          stale === initial,
        recovered: published === head && head !== initial,
      },
      {
        id: "zsh-search",
        before: unquoted.stderr.trim(),
        after: quoted.status === 0 ? files.join(", ") : quoted.stderr.trim(),
        reproduced:
          unquoted.status === 1 &&
          unquoted.stderr.includes("no matches found: --include=*.ts"),
        recovered:
          quoted.status === 0 && files.includes("src/domain/partner-ledger.ts"),
      },
    ];
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
