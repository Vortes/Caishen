import { isProxy } from "node:util/types";
import superjson from "superjson";
import type { PullResult } from "~/server/services/pull";

// tRPC gives the transformer only the value. A successful sync.pull opts in
// its own page by identity, for one serialization only.
const pullResults = new WeakSet<object>();

export function markPullResult(page: PullResult) {
  pullResults.add(page);
  return page;
}

// A tree of plain JSON needs no SuperJSON metadata. Leave shared references,
// special values and potentially unsafe keys to SuperJSON's normal walker.
function isPlainJson(value: unknown, seen: Set<object>): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number")
    return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== "object" || seen.has(value)) return false;
  // A proxy can report plain data descriptors but return different values.
  if (isProxy(value) || "toJSON" in value || Symbol.toStringTag in value)
    return false;
  seen.add(value);

  const array = Array.isArray(value);
  if (
    Object.getPrototypeOf(value) !==
    (array ? Array.prototype : Object.prototype)
  )
    return false;
  const keys = Object.keys(value);
  // Only dense arrays without extra enumerable properties are safe here.
  if (
    array &&
    (keys.length !== value.length || keys.some((key, i) => key !== String(i)))
  )
    return false;
  for (const key of keys) {
    if (key === "__proto__" || key === "constructor" || key === "prototype")
      return false;
    // An accessor could return a different value when tRPC stringifies it.
    if (!isPlainJson(Object.getOwnPropertyDescriptor(value, key)?.value, seen))
      return false;
  }
  return true;
}

export const outputTransformer = {
  serialize(value: unknown) {
    if (
      typeof value === "object" &&
      value !== null &&
      pullResults.delete(value) &&
      isPlainJson(value, new Set())
    )
      return { json: value };
    return superjson.serialize(value);
  },
  deserialize: superjson.deserialize,
};
