import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Both managed servers deliver to the run’s outbox instead of Resend.
const outbox = process.env.CAISHEN_E2E_OUTBOX;
if (!outbox)
  throw new Error("The Resend browser fixture requires its test outbox.");
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  if (url.hostname !== "api.resend.com") return originalFetch(input, init);
  if (
    new Headers(init?.headers).get("Authorization") !== "Bearer e2e-resend-key"
  )
    throw new Error("Refusing real Resend credentials in the browser fixture.");
  if (url.pathname !== "/emails")
    throw new Error(`Unhandled Resend fixture endpoint: ${url.pathname}`);
  if (typeof init?.body !== "string") throw new Error("Expected a JSON email.");
  const message = JSON.parse(init.body);
  if (
    !Array.isArray(message?.to) ||
    !message.to.length ||
    !message.to.every((address) => typeof address === "string") ||
    typeof message.text !== "string"
  )
    throw new Error("Expected email recipients and text.");
  const id = randomUUID();
  // Each run empties the outbox after this server has started.
  mkdirSync(outbox, { recursive: true });
  const file = join(outbox, `${Date.now()}-${id}.json`);
  writeFileSync(`${file}.tmp`, init.body);
  renameSync(`${file}.tmp`, file);
  return Response.json({ id });
};
