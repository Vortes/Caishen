"use client";

import { useState, type UIEvent } from "react";

export function useScrollFade() {
  const [more, setMore] = useState(false);
  const measure = (element: HTMLElement | null) => {
    if (!element) return;
    setMore(
      element.scrollHeight - element.scrollTop - element.clientHeight > 1,
    );
  };
  return {
    ref: measure,
    "data-more": more || undefined,
    onScroll: (event: UIEvent<HTMLElement>) => measure(event.currentTarget),
  };
}
