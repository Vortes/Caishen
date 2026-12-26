import { verifyWebhook, type WebhookEvent } from "@clerk/nextjs/webhooks";
import { NextRequest } from "next/server";
import { clerkSigningSecret, readBoundedBody } from "./integrations/validation";

const MAX_BODY_BYTES = 256 * 1024;

export class ClerkWebhookError extends Error {
  constructor(
    public readonly status: 400 | 413 | 503,
    message: string,
  ) {
    super(message);
    this.name = "ClerkWebhookError";
  }
}

export async function verifyClerkRequest(
  request: Request,
  signingSecret: string | undefined,
): Promise<{ messageId: string; event: WebhookEvent }> {
  const secret = clerkSigningSecret(signingSecret);
  if (!secret)
    throw new ClerkWebhookError(
      503,
      "Clerk webhook signing is not configured.",
    );
  const messageId = request.headers.get("svix-id")?.trim();
  const timestamp = request.headers.get("svix-timestamp")?.trim();
  const signature = request.headers.get("svix-signature")?.trim();
  if (
    !messageId ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(messageId) ||
    !timestamp ||
    !/^\d{1,13}$/.test(timestamp) ||
    !signature ||
    signature.length > 4096
  ) {
    throw new ClerkWebhookError(400, "Invalid Clerk webhook request.");
  }
  try {
    const body = await readBoundedBody(
      request,
      MAX_BODY_BYTES,
      () => new ClerkWebhookError(413, "Clerk webhook body is too large."),
    );
    if (!body)
      throw new ClerkWebhookError(400, "Invalid Clerk webhook request.");
    const verifiedRequest = new NextRequest(request.url, {
      method: "POST",
      headers: {
        "svix-id": messageId,
        "svix-timestamp": timestamp,
        "svix-signature": signature,
      },
      body,
    });
    const event = await verifyWebhook(verifiedRequest, {
      signingSecret: secret,
    });
    return { messageId, event };
  } catch (error) {
    if (error instanceof ClerkWebhookError) throw error;
    throw new ClerkWebhookError(400, "Invalid Clerk webhook request.");
  }
}
