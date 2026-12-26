import { useCallback, useState } from "react";

export function useFolds() {
  const [closed, setClosed] = useState<string[]>([]);
  const toggle = useCallback((id: string) => {
    setClosed((values) =>
      values.includes(id)
        ? values.filter((value) => value !== id)
        : [...values, id],
    );
  }, []);
  return { closed, setClosed, toggle };
}
