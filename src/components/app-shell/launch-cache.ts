"use client";

import { useEffect, useRef } from "react";
import { SHELL_PATH } from "~/components/workspace/routes";

// Keeps the shell on the device, so opening it never waits on the network:
// registers the worker in public/sw.js for the shell's addresses and, after
// every load, has it fetch whatever the server has changed since.
//
// Only deployed builds do. A local build shares its origin with whatever
// runs on that port next, and a development server's files change without
// changing their names, so a cache there would serve stale code; a build
// that isn't deployed removes any worker a deployed one left behind.

const WORKER = "/sw.js";
const deployed = (process.env.CAISHEN_BUILD ?? "development") !== "development";

export function useLaunchCache(pathname: string) {
  const started = useRef(false);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const start = () => {
      const first = !started.current;
      started.current = true;
      if (deployed) void keep(pathname, first);
      else if (first) void remove();
    };
    // After the page has loaded: nothing here helps this visit.
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => window.removeEventListener("load", start);
  }, [pathname]);
}

async function keep(pathname: string, first: boolean) {
  try {
    if (first)
      await navigator.serviceWorker.register(WORKER, { scope: SHELL_PATH });
    const { active } = await navigator.serviceWorker.ready;
    active?.postMessage({ type: first ? "refresh" : "visit", pathname });
  } catch {
    // Without the worker the shell loads from the network, as it always has.
  }
}

async function remove() {
  try {
    const registration =
      await navigator.serviceWorker.getRegistration(SHELL_PATH);
    if (!registration) return;
    await registration.unregister();
    await dropLaunchCache();
  } catch {
    // Nothing to remove, or storage is unavailable.
  }
}

/**
 * Forgets the shell this device keeps. For a build the server refuses as
 * too old (staleClient): the reload it asks for, and any launch after,
 * then gets the current build from the network instead of this one again.
 */
export async function dropLaunchCache() {
  try {
    for (const name of await caches.keys())
      if (name.startsWith("caishen-shell-")) await caches.delete(name);
  } catch {
    // Nothing is kept: storage is unavailable, or was never used.
  }
}
