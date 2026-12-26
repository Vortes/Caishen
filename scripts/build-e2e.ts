import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dist = process.env.NEXT_DIST_DIR;
const stamp = "node_modules/.cache/caishen-e2e-build";

// Check what Next will read, including untracked sources, env files, generated
// Prisma code and Tailwind's scan of the project. Ignore Next's own outputs.
function digest(root: string, ignore: string[], extra: string[]) {
  const hash = createHash("sha256");
  function include(path: string) {
    const data = readFileSync(path);
    hash.update(JSON.stringify([path, data.length])).update(data);
  }
  function visit(dir: string) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (dir === root && ignore.includes(file.name)) continue;
      const path = join(dir, file.name);
      if (file.isDirectory()) visit(path);
      else if (file.isFile()) include(path);
      else throw new Error("Cannot fingerprint a link or special file.");
    }
  }
  for (const file of extra) include(file);
  visit(root);
  return hash.digest("hex");
}

function inputs() {
  // Only the production bundle is shared. Database URLs and server-only
  // secrets belong to the new test server on every run.
  const env = Object.keys(process.env)
    .filter(
      (key) =>
        key.startsWith("NEXT_PUBLIC_") ||
        [
          "VERCEL_GIT_COMMIT_SHA",
          "NODE_ENV",
          "NODE_OPTIONS",
          "NEXT_DIST_DIR",
          "SKIP_ENV_VALIDATION",
        ].includes(key),
    )
    .sort()
    .map((key) => [key, process.env[key]]);
  const source = digest(
    ".",
    [".git", "node_modules", ".next", "next-env.d.ts"],
    ["node_modules/.package-lock.json"],
  );
  return createHash("sha256")
    .update(JSON.stringify([process.cwd(), process.version, env, source]))
    .digest("hex");
}

function outputs(dir: string) {
  // A matching BUILD_ID alone would miss a removed chunk or a partial build.
  return digest(dir, ["cache", "trace"], [join(dir, "BUILD_ID")]);
}

function tryRead(read: () => string) {
  try {
    return read();
  } catch {
    return;
  }
}

const before = dist && !process.env.CI && tryRead(inputs);
const existing = before && dist && tryRead(() => outputs(dist));
if (
  existing &&
  tryRead(() => readFileSync(stamp, "utf8")) === before + existing
) {
  console.log("Reusing the unchanged local Playwright build.");
} else {
  const result = spawnSync(
    process.execPath,
    ["--run", "build", "--", "--no-lint"],
    {
      stdio: "inherit",
    },
  );
  process.exitCode = result.status ?? 1;
  if (result.status === 0 && dist && before && tryRead(inputs) === before) {
    try {
      const built = outputs(dist);
      mkdirSync("node_modules/.cache", { recursive: true });
      writeFileSync(stamp, before + built);
    } catch {
      // An unavailable cache must not fail a successful build.
    }
  }
}
