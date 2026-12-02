import { type NextRequest } from "next/server";
import {
  authorizationServer,
  discoveryCors,
  mcpResource,
} from "~/server/mcp/oauth";

// Tells an assistant where to sign the user in for /mcp (RFC 9728).
export function GET(request: NextRequest) {
  return Response.json(
    {
      resource: mcpResource(request.nextUrl.origin),
      resource_name: "Caishen",
      authorization_servers: [authorizationServer()],
      bearer_methods_supported: ["header"],
      scopes_supported: ["profile", "email"],
    },
    { headers: discoveryCors },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: discoveryCors });
}
