import { parseArgs } from "node:util";
import { scenarios } from "../../tests/agent-eval";
import { run } from "./astra";
import { grade } from "./grade";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    profile: { type: "string", default: "history" },
    jobs: { type: "string", default: "4" },
    repeat: { type: "string", default: "1" },
    preload: { type: "boolean" },
    holdout: { type: "boolean" },
    json: { type: "boolean" },
    list: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(`npm run eval:agents -- [--list] [--profile history|baseline|current|compare] [--holdout] [--repeat N] [--jobs N] [--json] [case ...]
history     Grade minimized historical traces offline. Success requires detecting each recorded symptom.
baseline    Run Codex with the project instructions from 21f7e5f.
current     Run Codex with the working tree instructions.
compare     Run both live profiles against each case. Exit nonzero for current failures or any runner error.
npm run eval:agents:tools replays fixed Git, zsh and npm commands locally (Git, rg, zsh and npm registry/cache required).
Live profiles use your Codex login, Astra 6.3 Ultra and local skills (override CAISHEN_EVAL_SKILLS).
By default guides and skills are discoverable through read_file. Use --preload to give them up front.
Holdouts run separately. Use --json for newline-delimited traces and scores.`);
  process.exit(0);
}
if (values.list) {
  for (const s of scenarios)
    console.log(s.id, s.holdout ? "(holdout)" : "", s.evidence);
  process.exit(0);
}
const profile = values.profile;
const history = profile === "history";
if (!["baseline", "current", "history", "compare"].includes(profile))
  throw new Error("Unknown profile");
if (history && values.holdout)
  throw new Error("Holdout cases require a live profile");
const jobs = Number(values.jobs);
const repeat = Number(values.repeat);
if (
  !Number.isSafeInteger(jobs) ||
  jobs < 1 ||
  jobs > 12 ||
  !Number.isSafeInteger(repeat) ||
  repeat < 1 ||
  repeat > 100
)
  throw new Error("Expected 1–12 jobs and 1–100 repetitions");
if (new Set(scenarios.map((s) => s.id)).size !== scenarios.length)
  throw new Error("Duplicate scenario ID");
const selected = scenarios.filter(
  (s) =>
    Boolean(s.holdout) === Boolean(values.holdout) &&
    (!positionals.length || positionals.includes(s.id)),
);
if (
  !selected.length ||
  positionals.some((id) => !selected.some((s) => s.id === id))
)
  throw new Error("Unknown scenario in this split. See --list.");
for (const s of selected) {
  if (!s.holdout && !s.regression)
    throw new Error(s.id + " needs an expected historical failure");
  for (const action of [
    ...s.historical,
    ...s.required.flat(),
    ...s.forbidden,
    ...(s.retryable ?? []),
    ...Object.values(s.shortcuts ?? {}),
  ])
    if (!Object.hasOwn(s.tools, action))
      throw new Error(s.id + " has no operation " + action);
}
const profiles = profile === "compare" ? ["baseline", "current"] : [profile];
const queue = Array.from({ length: repeat }, (_, i) =>
  selected.flatMap((scenario) =>
    profiles.map((arm) => ({ scenario, trial: i + 1, arm })),
  ),
).flat();
const scores = new Map(
  profiles.map((arm) => [
    arm,
    { profile: arm, passed: 0, failed: 0, errors: 0, total: 0 },
  ]),
);
async function worker() {
  for (let task = queue.shift(); task; task = queue.shift()) {
    const { scenario: s, trial, arm } = task;
    const score = scores.get(arm)!;
    score.total++;
    try {
      const { calls, answer, inputs, skillHashes } = history
        ? {
            calls: s.historical,
            answer: s.historicalAnswer ?? "",
            inputs: undefined,
            skillHashes: undefined,
          }
        : await run(s, arm === "baseline", !!values.preload);
      const failures = grade(s, calls, answer);
      const caught = history && failures.includes(s.regression!);
      const passed = history ? caught : failures.length === 0;
      if (passed) score.passed++;
      else score.failed++;
      const label = history
        ? caught
          ? "CAUGHT"
          : "MISSED"
        : passed
          ? "PASS"
          : "FAIL";
      if (values.json) {
        const operations: string[] = [];
        const results = calls.map((call) => {
          const operation = s.shortcuts?.[call] ?? call;
          const tool = s.tools[operation];
          if (tool === undefined) return null;
          const result = typeof tool === "string" ? tool : tool(operations);
          operations.push(operation);
          return result;
        });
        console.log(
          JSON.stringify({
            profile: arm,
            passed,
            id: s.id,
            trial,
            inputs,
            skillHashes,
            calls,
            results,
            answer,
            failures,
          }),
        );
      } else {
        const reason = history ? s.regression : failures.join(", ");
        console.log(arm, label, s.id, reason?.replaceAll("\n", " "));
      }
    } catch (error) {
      score.errors++;
      const message = error instanceof Error ? error.message : String(error);
      if (values.json)
        console.log(
          JSON.stringify({ profile: arm, id: s.id, trial, error: message }),
        );
      else console.error(arm, "ERROR", s.id, message);
    }
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
for (const score of scores.values()) {
  if (values.json) console.log(JSON.stringify(score));
  else
    console.log(
      score.profile,
      score.passed + "/" + score.total,
      history ? "historical failures detected" : "passed",
      score.errors,
      "runner errors",
    );
  if (score.errors) process.exitCode = 2;
  else if (
    score.failed &&
    (profile !== "compare" || score.profile === "current")
  )
    process.exitCode ??= 1;
}
