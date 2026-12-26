import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

export async function handleMcpRequest(request: Request, server: McpServer) {
  // Stateless: every request carries its token and stands alone, so any
  // serverless instance can answer it.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  const response = await transport.handleRequest(request);
  if (request.method !== "GET" || response.status !== 200) return response;

  // Let the SDK validate the GET first. We have no events to push between
  // requests, so cancel its keepalive stream and decline it with MCP's 405.
  await response.body?.cancel();
  return new Response(null, {
    status: 405,
    headers: { Allow: "POST, DELETE, OPTIONS", "Cache-Control": "no-store" },
  });
}
