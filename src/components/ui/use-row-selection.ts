"use client";

import { useEffect, useMemo, useState } from "react";

export function useRowSelection(checked: readonly string[]) {
  const checkedIds = useMemo(() => new Set(checked), [checked]);
  const [previous, setPrevious] = useState(checkedIds);
  const [entering, setEntering] = useState(() => new Set<string>());
  const [keyboard, setKeyboard] = useState(false);
  if (previous !== checkedIds) {
    setPrevious(checkedIds);
    setEntering(new Set(checked.filter((id) => !previous.has(id))));
  }
  useEffect(() => {
    if (!entering.size) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setEntering(new Set()));
    });
    return () => cancelAnimationFrame(frame);
  }, [entering]);
  return {
    isChecked: (id: string) => checkedIds.has(id),
    listProps: {
      "data-instant": keyboard || undefined,
      onKeyDownCapture: () => setKeyboard(true),
      onPointerDownCapture: () => setKeyboard(false),
    },
    rowProps: (id: string) => ({
      "data-checked": checkedIds.has(id) || undefined,
      "data-entering": entering.has(id) || undefined,
    }),
  };
}
