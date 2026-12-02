import { authorizationServer, discoveryCors } from "~/server/mcp/oauth";

// Assistants from before protected resource metadata look for the
// authorization server's own metadata on this origin; it is Clerk's.
export async function GET() {
  const response = await fetch(
    `${authorizationServer()}/.well-known/oauth-authorization-server`,
  );
  return Response.json(await response.json(), {
    status: response.status,
    headers: { ...discoveryCors, "Cache-Control": "public, max-age=3600" },
  });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: discoveryCors });
}
