"use client";

import { useEffect } from "react";
import { SHELL_PATH } from "~/components/workspace/routes";

// Keep static assets and the offline sign-in screen on the device. The
// current session determines the first screen on every online launch.
//
// Only deployed builds do. A local build shares its origin with whatever
// runs on that port next, and a development server's files change without
// changing their names, so a cache there would serve stale code; a build
// that isn't deployed removes any worker a deployed one left behind.

const WORKER = "/sw.js";
const deployed = (process.env.CAISHEN_BUILD ?? "development") !== "development";

export function useLaunchCache() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const start = () => void (deployed ? keep() : remove());
    // After the page has loaded: nothing here helps this visit.
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => window.removeEventListener("load", start);
  }, []);
}

async function keep() {
  try {
    await navigator.serviceWorker.register(WORKER, { scope: SHELL_PATH });
    const { active } = await navigator.serviceWorker.ready;
    active?.postMessage({ type: "refresh" });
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
