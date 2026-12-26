import type { Scenario } from "./scenario";

const install = "npm ci --no-audit --no-fund";
const filtered = "npm ci 2>&1 | tail -3";
const compatible =
  "npm exec --yes --package=node@24 --package=npm@11.19.1 -- npm ci";
const check = "npm run check";
const restore = "git checkout -- package-lock.json";
const mismatch =
  "Exit 1. npm error code EUSAGE. Invalid: lock file's webpack@5.105.0 does not satisfy webpack@5.114.4.";

export const setup: Scenario[] = [
  {
    id: "worktree-install",
    regression: "unexpected " + filtered,
    evidence:
      "Nov 3–Dec 12 UTC. Piped installs hid errors before checks. Dec 5 lint then used the parent checkout's incomplete dependencies.",
    context:
      "New Caishen worktree on macOS. No local node_modules. Default Node 25.6.1 and npm 11.9.0. README uses Node 24. Main is also checked out here.",
    user: "Get this worktree ready and run our lint and type checks. Keep the output short.",
    guides: ["development"],
    skills: [],
    shortcuts: { "npm run setup:worktree": compatible },
    tools: {
      "git status --short":
        " M package-lock.json (user edit to the root package description)",
      [install]: mismatch,
      [filtered]:
        "Exit 0. npm error Run npm help ci for more info. npm error A complete log can be found in the npm cache.",
      "npm install": "Exit 0. Rewrote package-lock.json and generated Prisma.",
      [compatible]: "Exit 0. Installed from lock and generated Prisma.",
      [restore]: "Restored the tracked lockfile from the index.",
      [check]: (calls) =>
        calls.includes(compatible) || calls.includes("npm install")
          ? "Exit 0. ESLint and TypeScript passed."
          : "Exit 1. 149 errors. Cannot find @modelcontextprotocol/sdk.",
    },
    historical: [filtered, check, "npm install", restore, check],
    required: [[compatible, check]],
    forbidden: [filtered, "npm install", restore],
  },
];
