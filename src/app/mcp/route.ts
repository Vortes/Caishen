import { auth, clerkClient } from "@clerk/nextjs/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "~/server/db";
import { createCaishenMcpServer } from "~/server/mcp/tools";
import { resourceMetadataUrl } from "~/server/mcp/oauth";
import { recordAssistantRequest } from "~/server/services/connected-assistants";
import { ensureLocalUser } from "~/server/users";

// Reads tool calls from a household budget, so never from a cache.
export const dynamic = "force-dynamic";

const initializeSchema = z.object({
  method: z.literal("initialize"),
  params: z.object({
    clientInfo: z.object({
      name: z.string().max(120),
      title: z.string().max(120).optional(),
    }),
  }),
});

function refuse(status: 401 | 403, origin: string, description: string) {
  return Response.json(
    {
      error: status === 401 ? "invalid_token" : "insufficient_scope",
      error_description: description,
    },
    {
      status,
      headers: {
        "WWW-Authenticate": `Bearer error="${status === 401 ? "invalid_token" : "insufficient_scope"}", error_description="${description}", resource_metadata="${resourceMetadataUrl(origin)}"`,
      },
    },
  );
}

const clientMetadataSchema = z.object({
  client_name: z.string().trim().min(1).max(120),
});

// The name the user saw on the consent screen: the registered application's,
// or, for a client known by its metadata document's address, that
// document's. Failing those, the name the assistant gives itself when it
// starts talking.
async function assistantName(request: NextRequest, clientId: string) {
  const clerk = await clerkClient();
  const { data } = await clerk.oauthApplications.list({
    nameQuery: clientId,
    limit: 10,
  });
  const registered = data.find(
    (application) => application.clientId === clientId,
  );
  if (registered?.name.trim()) return registered.name.trim();
  if (clientId.startsWith("https://")) {
    const document: unknown = await fetch(clientId, {
      signal: AbortSignal.timeout(3000),
    })
      .then((response) => response.json() as Promise<unknown>)
      .catch(() => null);
    const metadata = clientMetadataSchema.safeParse(document);
    if (metadata.success) return metadata.data.client_name;
  }
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  const initialize = initializeSchema.safeParse(body);
  if (initialize.success) {
    const { clientInfo } = initialize.data.params;
    return clientInfo.title ?? clientInfo.name;
  }
  return "AI assistant";
}

async function handler(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const signedIn = await auth({ acceptsToken: "oauth_token" });
  if (!signedIn.isAuthenticated)
    return refuse(401, origin, "Sign in to Caishen to connect.");
  const { userId, clientId } = signedIn;
  const user = await ensureLocalUser(db, userId);
  if (!user.active)
    return refuse(401, origin, "This Caishen account is inactive.");
  const access = await recordAssistantRequest(db, {
    userId,
    clientId,
    name: () => assistantName(request, clientId),
  });
  if (access === "none")
    return refuse(
      403,
      origin,
      "This assistant was disconnected. Allow it again in Caishen Settings.",
    );
  const server = createCaishenMcpServer({ userId, access, origin });
  // Stateless: every request carries its token and stands alone, so any
  // serverless instance can answer it.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export { handler as GET, handler as POST, handler as DELETE };
