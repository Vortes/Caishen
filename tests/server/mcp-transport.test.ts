import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { handleMcpRequest } from "../../src/server/mcp/transport";

void test("MCP declines valid event streams but preserves GET protocol errors", async (t) => {
  const get = (headers: HeadersInit) => {
    const server = new McpServer({ name: "test", version: "1.0.0" });
    t.after(() => server.close());
    return handleMcpRequest(
      new Request("https://caishen.example/mcp", { headers }),
      server,
    );
  };
  const accept = "text/event-stream";
  assert.equal((await get({})).status, 406);
  assert.equal(
    (await get({ accept, "MCP-Protocol-Version": "unsupported" })).status,
    400,
  );

  const response = await get({ accept });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST, DELETE, OPTIONS");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.body, null);
});
