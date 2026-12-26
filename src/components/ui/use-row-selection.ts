"use client";

import { useEffect, useMemo, useState } from "react";

export function useRowSelection(checked: readonly string[]) {
  const ids = useMemo(() => new Set(checked), [checked]);
  const [previous, setPrevious] = useState(ids);
  const [entering, setEntering] = useState(() => new Set<string>());
  const [keyboard, setKeyboard] = useState(false);
  if (previous !== ids) {
    setPrevious(ids);
    setEntering(new Set(checked.filter((id) => !previous.has(id))));
  }
  useEffect(() => {
    if (!entering.size) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setEntering(new Set()));
    });
    return () => cancelAnimationFrame(frame);
  }, [entering]);
  const isChecked = (id: string) => ids.has(id);
  return {
    isChecked,
    listProps: {
      "data-instant": keyboard || undefined,
      onKeyDownCapture: () => setKeyboard(true),
      onPointerDownCapture: () => setKeyboard(false),
    },
    rowProps: (id: string) => ({
      "data-checked": isChecked(id) || undefined,
      "data-entering": entering.has(id) || undefined,
    }),
  };
}
