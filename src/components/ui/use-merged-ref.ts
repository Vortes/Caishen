"use client";

import { useCallback, type Ref, type RefObject } from "react";

export function useMergedRef<T>(
  local: RefObject<T | null>,
  forwarded: Ref<T> | undefined,
) {
  return useCallback(
    (node: T | null) => {
      local.current = node;
      if (typeof forwarded !== "function") {
        if (forwarded) forwarded.current = node;
        return;
      }
      // React calls a returned cleanup instead of passing null on detach.
      const cleanup = forwarded(node);
      if (typeof cleanup === "function")
        return () => {
          local.current = null;
          cleanup();
        };
    },
    [local, forwarded],
  );
}
