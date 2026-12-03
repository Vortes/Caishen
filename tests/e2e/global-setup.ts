import { rm } from "node:fs/promises";
import { outboxPath } from "./environment";

// A run starts with an empty outbox and no spec empties it again: specs run
// in parallel, and each finds its own mail by the address it was sent to.
export default async function globalSetup() {
  await rm(outboxPath, { recursive: true, force: true });
}
