import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const cache = "node_modules/.cache/caishen-check";

// Typed lint rules can change their verdict on an untouched file when an
// import changes. Reuse only a clean result for the entire input set.
function inputs() {
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify([
      process.cwd(),
      process.version,
      process.env.NODE_OPTIONS,
      process.env.NODE_ENV,
      process.env.ESLINT_USE_FLAT_CONFIG,
    ]),
  );
  function include(path: string) {
    const bytes = readFileSync(path);
    hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  function visit(dir: string): boolean {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", ".next"].includes(file.name)) continue;
      if (file.isSymbolicLink()) return false;
      const path = join(dir, file.name);
      if (file.isDirectory()) {
        if (!visit(path)) return false;
      } else if (
        file.isFile() &&
        /\.(?:[cm]?[jt]sx?|jsonc?)$/.test(file.name)
      ) {
        include(path);
      }
    }
    return true;
  }

  try {
    include("node_modules/.package-lock.json");
    if (!visit(".")) return;
    for (const dir of [".next/types", ".next/cache/e2e-build/types"]) {
      if (existsSync(dir) && !visit(dir)) return;
    }
    return hash.digest("hex");
  } catch {
    // Missing install metadata or a file changing during the scan.
    return;
  }
}

function lastPass() {
  try {
    return readFileSync(cache, "utf8");
  } catch {
    return;
  }
}

const args = process.argv.slice(2);
const before = process.env.CI || args.length ? undefined : inputs();
if (before && lastPass() === before) {
  console.log("ESLint and TypeScript passed with these inputs unchanged.");
} else {
  const child = spawn(
    process.execPath,
    ["--run", "check:full", "--", ...args],
    {
      stdio: ["inherit", "pipe", "pipe"],
    },
  );
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  const [code] = (await once(child, "close")) as [number | null];
  process.exitCode = code ?? 1;

  // A warning should still be shown on the next run. Don't record a pass
  // if any source changed while the checks ran, either.
  if (
    code === 0 &&
    before &&
    !child.stdout.readableDidRead &&
    !child.stderr.readableDidRead &&
    inputs() === before
  ) {
    try {
      mkdirSync("node_modules/.cache", { recursive: true });
      writeFileSync(cache, before);
    } catch {
      // A read-only install can still be checked.
    }
  }
}
