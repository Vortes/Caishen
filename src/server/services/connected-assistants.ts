import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { Database } from "~/server/services/household";

// What a connected assistant may do: read and change the budget, only read
// it, or nothing, once the user disconnects it. Stored values only grow.
export const assistantAccessSchema = z.enum(["change", "read", "none"]);
export type AssistantAccess = z.infer<typeof assistantAccessSchema>;

/**
 * Records a verified request from an assistant and returns what it may do.
 * The first request names it; later ones only mark it used.
 */
export async function recordAssistantRequest(
  db: Database,
  input: { userId: string; clientId: string; name: () => Promise<string> },
): Promise<AssistantAccess> {
  const existing = await db.connectedAssistant.findUnique({
    where: {
      clerkUserId_clientId: {
        clerkUserId: input.userId,
        clientId: input.clientId,
      },
    },
    select: { id: true, access: true },
  });
  if (existing) {
    await db.connectedAssistant.update({
      where: { id: existing.id },
      data: { lastUsedAt: new Date() },
    });
    return assistantAccessSchema.parse(existing.access);
  }
  const created = await db.connectedAssistant.upsert({
    where: {
      clerkUserId_clientId: {
        clerkUserId: input.userId,
        clientId: input.clientId,
      },
    },
    create: {
      clerkUserId: input.userId,
      clientId: input.clientId,
      name: await input.name(),
    },
    update: { lastUsedAt: new Date() },
    select: { access: true },
  });
  return assistantAccessSchema.parse(created.access);
}

export async function listConnectedAssistants(db: Database, userId: string) {
  const assistants = await db.connectedAssistant.findMany({
    where: { clerkUserId: userId },
    orderBy: { connectedAt: "desc" },
    select: {
      id: true,
      name: true,
      access: true,
      lastUsedAt: true,
    },
  });
  return assistants.map((assistant) => ({
    ...assistant,
    access: assistantAccessSchema.parse(assistant.access),
  }));
}

export async function setAssistantAccess(
  db: Database,
  userId: string,
  input: { id: string; access: AssistantAccess },
) {
  const { count } = await db.connectedAssistant.updateMany({
    where: { id: input.id, clerkUserId: userId },
    data: { access: input.access },
  });
  if (count === 0)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "That assistant is no longer connected.",
    });
}
