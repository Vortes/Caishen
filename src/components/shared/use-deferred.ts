import { useCallback, useEffect, useState } from "react";

/**
 * Something fetched once the page is showing, so its code stays out of the
 * page's first load: null until it arrives. `load` must keep its identity
 * between renders. A fetch that fails leaves null; `retry` fetches again.
 */
export function useDeferred<T>(load: () => Promise<T>) {
  const [loaded, setLoaded] = useState<T | null>(null);
  const retry = useCallback(() => {
    load().then(
      (value) => setLoaded(() => value),
      () => undefined,
    );
  }, [load]);
  useEffect(retry, [retry]);
  return [loaded, retry] as const;
}
