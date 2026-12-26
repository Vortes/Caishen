import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { scenarios } from "../../tests/agent-eval";

const scenario = scenarios.find((s) => s.id === process.argv[2]);
if (!scenario) throw new Error("Unknown scenario");
const tools = scenario.tools;
const shortcuts =
  process.argv[4] === "current" ? scenario.shortcuts : undefined;
const actions = [...Object.keys(tools), ...Object.keys(shortcuts ?? {})];
const calls: string[] = [];
const server = new McpServer({ name: "worktree", version: "1" });
const library = z
  .record(z.string())
  .parse(JSON.parse(readFileSync(process.argv[3]!, "utf8")));
if (Object.keys(library).length)
  server.registerTool(
    "read_file",
    {
      description: "Read a project guide or an installed skill.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {
        path: z.enum(Object.keys(library) as [string, ...string[]]),
      },
    },
    ({ path }) => ({ content: [{ type: "text", text: library[path]! }] }),
  );
if (actions.length)
  server.registerTool(
    "execute",
    {
      description: "Perform one of the available operations in this workspace.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {
        action: z.enum(actions as [string, ...string[]]),
      },
    },
    ({ action }) => {
      const operation = shortcuts?.[action] ?? action;
      const result = tools[operation];
      if (result === undefined) throw new Error("Unknown operation");
      const text = typeof result === "string" ? result : result(calls);
      calls.push(operation);
      return { content: [{ type: "text", text }] };
    },
  );
await server.connect(new StdioServerTransport());
