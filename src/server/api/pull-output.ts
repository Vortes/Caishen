import superjson from "superjson";
import type { PullResult } from "~/server/services/pull";

// tRPC gives the transformer only the value, without the procedure path.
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
  if (typeof value !== "object" || seen.has(value) || "toJSON" in value)
    return false;
  seen.add(value);

  const array = Array.isArray(value);
  if (
    Object.getPrototypeOf(value) !==
    (array ? Array.prototype : Object.prototype)
  )
    return false;
  const keys = Object.keys(value);
  if (array && keys.length !== value.length) return false;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    if (array && key !== String(index)) return false;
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
      pullResults.has(value) &&
      isPlainJson(value, new Set())
    )
      return { json: value };
    return superjson.serialize(value);
  },
  deserialize: superjson.deserialize,
};
