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
    if (deployed && !("serviceWorker" in navigator)) return;
    const start = () => void (deployed ? keep() : remove());
    // After the page has loaded: nothing here helps this visit.
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => window.removeEventListener("load", start);
  }, []);
}

async function keep() {
  try {
    const workers = navigator.serviceWorker;
    const controller = workers.controller;
    const registration = await workers.register(WORKER, { scope: SHELL_PATH });
    // A new worker fills its cache during install, even if the previous
    // worker still controls this page. Only a continuing worker needs a nudge.
    if (
      controller &&
      controller === registration.active &&
      !registration.installing &&
      !registration.waiting
    )
      controller.postMessage({ type: "refresh" });
  } catch {
    // Without the worker the shell loads from the network, as it always has.
  }
}

async function remove() {
  try {
    const registration =
      await navigator.serviceWorker?.getRegistration(SHELL_PATH);
    await registration?.unregister();
  } catch {
    // The browser may still allow cache access without worker access.
  }
  await dropLaunchCache();
}

/**
 * Forgets the shell this device keeps. For a build the server refuses as
 * too old (staleClient): the reload it asks for, and any launch after,
 * then gets the current build from the network instead of this one again.
 */
export async function dropLaunchCache() {
  let names: string[];
  try {
    names = await caches.keys();
  } catch {
    return;
  }
  await Promise.allSettled(
    names
      .filter((name) => name.startsWith("caishen-shell-"))
      .map(async (name) => caches.delete(name)),
  );
}
