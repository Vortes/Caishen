import { env } from "~/env";

// Clerk signs assistants in (OAuth 2.1). Its Frontend API, which the
// publishable key encodes, is the authorization server.
export function authorizationServer() {
  const encoded = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.split("_")[2] ?? "";
  const host = Buffer.from(encoded, "base64")
    .toString("utf8")
    .replace(/\$$/, "");
  return `https://${host}`;
}

export const mcpResource = (origin: string) => `${origin}/mcp`;
export const resourceMetadataUrl = (origin: string) =>
  `${origin}/.well-known/oauth-protected-resource/mcp`;

// MCP clients read the discovery documents from the browser too.
export const discoveryCors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};
