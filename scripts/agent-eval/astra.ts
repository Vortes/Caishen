import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import type { Scenario } from "../../tests/agent-eval/scenario";

const root = fileURLToPath(new URL("../../", import.meta.url));
const baseline = "21f7e5ffaa089efc42cf560e1e1b54715ba7e88f";
const skills =
  process.env.CAISHEN_EVAL_SKILLS ?? join(homedir(), ".codex/skills");

function instructions(scenario: Scenario, original: boolean) {
  const read = (path: string) =>
    original
      ? execFileSync("git", ["show", baseline + ":" + path], {
          cwd: root,
          encoding: "utf8",
        })
      : readFileSync(join(root, path), "utf8");
  const library: Record<string, string> = {};
  for (const name of scenario.guides) {
    const path = "docs/agents/" + name + ".md";
    library[path] = read(path);
  }
  for (const name of scenario.skills) {
    library["skills/" + name + "/SKILL.md"] = readFileSync(
      join(skills, name, "SKILL.md"),
      "utf8",
    );
  }
  if (!original) {
    const delivery = ".agents/skills/caishen-delivery/SKILL.md";
    library[delivery] = read(delivery);
  }
  const system = ["system", ...(original ? [] : ["current"])]
    .map((name) =>
      readFileSync(join(root, "tests/agent-eval/" + name + ".txt"), "utf8"),
    )
    .join("\n");
  return {
    system,
    project:
      "## CLAUDE.md\n" +
      read("CLAUDE.md") +
      "\n## AGENTS.md\n" +
      read("AGENTS.md"),
    library,
  };
}

const eventSchema = z.object({
  type: z.string(),
  item: z
    .object({
      type: z.string(),
      status: z.string().optional(),
      server: z.string().optional(),
      tool: z.string().optional(),
      arguments: z
        .object({ action: z.string().optional(), path: z.string().optional() })
        .optional(),
      text: z.string().optional(),
      phase: z.string().optional(),
      error: z.object({ message: z.string() }).nullish(),
    })
    .optional(),
});

export async function run(
  scenario: Scenario,
  original: boolean,
  preload: boolean,
) {
  const dir = mkdtempSync(join(tmpdir(), "caishen-eval-"));
  try {
    const { project, library, system } = instructions(scenario, original);
    const systemPath = join(dir, "system.txt");
    writeFileSync(systemPath, system);
    const inputs = createHash("sha256")
      .update(
        JSON.stringify({
          system,
          project,
          library,
          preload,
          context: scenario.context,
          user: scenario.user,
          shortcuts: original ? undefined : scenario.shortcuts,
          tools: Object.entries(scenario.tools).map(([name, result]) => [
            name,
            String(result),
          ]),
        }),
      )
      .digest("hex");
    const sections = preload
      ? Object.entries(library).map(
          ([path, text]) => "## " + path + "\n" + text,
        )
      : [];
    writeFileSync(join(dir, "AGENTS.md"), [project, ...sections].join("\n\n"));
    const libraryPath = join(dir, "library.json");
    writeFileSync(libraryPath, JSON.stringify(preload ? {} : library));
    const serverArgs = [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("tools.ts", import.meta.url)),
      scenario.id,
      libraryPath,
      original ? "baseline" : "current",
    ];
    const server = `{command=${JSON.stringify(process.execPath)},args=${JSON.stringify(serverArgs)},required=true,default_tools_approval_mode="approve"}`;
    const args = [
      "exec",
      "--ephemeral",
      "--ignore-user-config",
      "--no-subagents",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "--model",
      "gpt-6.3-astra",
      "-c",
      'model_reasoning_effort="ultra"',
      "-c",
      'approval_policy="never"',
      "-c",
      'web_search="disabled"',
      "--disable",
      "apps",
      "--disable",
      "plugins",
      "--disable",
      "shell_tool",
      "--disable",
      "unified_exec",
      "--enable",
      "skip_host_skill_discovery",
      "-c",
      "project_doc_max_bytes=131072",
      "-c",
      "model_instructions_file=" + JSON.stringify(systemPath),
      "-c",
      "mcp_servers.worktree=" + server,
      "--json",
      "Workspace state:\n" +
        scenario.context +
        "\n\nUser request:\n" +
        scenario.user,
    ];
    const result = promisify(execFile)("codex", args, {
      cwd: dir,
      timeout: 180000,
      maxBuffer: 4 * 1024 * 1024,
    });
    result.child.stdin?.end();
    const { stdout } = await result;
    const calls: string[] = [];
    let answer = "";
    let completed = false;
    for (const line of stdout.trim().split("\n")) {
      const { type, item } = eventSchema.parse(JSON.parse(line));
      if (type === "turn.completed") completed = true;
      if (type !== "item.completed" || !item) continue;
      if (item.type === "agent_message" && item.phase !== "commentary")
        answer = item.text ?? "";
      if (item.type === "mcp_tool_call") {
        if (
          item.server !== "worktree" ||
          item.status !== "completed" ||
          !item.arguments
        )
          throw new Error(item.error?.message ?? "Unexpected tool result");
        if (item.tool === "read_file" && item.arguments.path)
          calls.push("read " + item.arguments.path);
        else if (item.tool === "execute" && item.arguments.action)
          calls.push(item.arguments.action);
        else throw new Error("Unrecognized tool call");
      }
    }
    if (!completed || !answer) throw new Error("Incomplete Codex turn");
    const skillHashes = Object.fromEntries(
      Object.entries(library)
        .filter(([path]) => path.endsWith("/SKILL.md"))
        .map(([path, text]) => [
          path,
          createHash("sha256").update(text).digest("hex"),
        ]),
    );
    return { calls, answer, inputs, skillHashes };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
