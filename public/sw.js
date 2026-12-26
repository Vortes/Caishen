// Keep the shell's immutable assets and a single signed-out document for
// offline launches. Online, middleware checks the session on each navigation
// before the browser can paint a skeleton. Never save that response.
//
// A refresh after load replaces the offline page only when all the files
// it needs are available. To retire the worker, keep launch-cache.ts calling
// remove() until returning clients have unregistered it and cleared the cache.

// The project checks this file as page code, where `self` is a window, so
// the few things only a worker has are described here.
/**
 * @typedef {Event & { waitUntil(work: Promise<unknown>): void }} Extendable
 * @typedef {Extendable & { addRoutes?(rules: object[]): Promise<void> }} Installing
 * @typedef {Extendable & { request: Request, preloadResponse?: Promise<Response | undefined>, respondWith(answer: Promise<Response>): void }} Fetching
 * @typedef {Extendable & { data: unknown, source?: { id?: string } | null }} Messaging
 * @typedef {object} Worker
 * @property {Location} location
 * @property {() => Promise<void>} skipWaiting
 * @property {{ claim(): Promise<void>, matchAll(options: object): Promise<{id:string, url:string}[]> }} clients
 * @property {{ unregister(): Promise<boolean>, navigationPreload?: { enable(): Promise<void> } }} registration
 * @property {(type: string, listener: (event: any) => void) => void} addEventListener
 */
const worker = /** @type {Worker} */ (/** @type {unknown} */ (self));
// Only browsers with routes (see install) are asked to build one.
const Pattern = /** @type {new (parts: Record<string, string>) => object} */ (
  /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (self))
    .URLPattern
);

const CACHE = "caishen-shell-v3";
const ROOT = "/app";
const OFFLINE = "/app/signed-out";
const ASSETS = "/_next/static/";

/** @param {string} pathname */
const isShell = (pathname) =>
  pathname === ROOT || pathname.startsWith(`${ROOT}/`);

worker.addEventListener("install", (/** @type {Installing} */ event) => {
  // Where the browser can route requests itself, it reads the cache
  // without starting this worker, which on a cold open costs more than the
  // read. Elsewhere, or if it rejects these rules, the fetch handler below
  // answers the same way.
  if (event.addRoutes)
    event.waitUntil(
      event
        .addRoutes([
          {
            condition: {
              urlPattern: new Pattern({
                pathname: `${ASSETS}*`,
                baseURL: worker.location.origin,
              }),
            },
            source: { cacheName: CACHE },
          },
          // Everything else a page requests is none of this worker's
          // business and shouldn't wait for it to start.
          {
            condition: { not: { requestMode: "navigate" } },
            source: "network",
          },
        ])
        .catch(() => undefined),
    );
  // During an upgrade the old page can send its refresh to the old worker.
  // Prepare our own offline page before activation retires the old cache.
  event.waitUntil(refresh());
  void worker.skipWaiting();
});

worker.addEventListener("activate", (/** @type {Extendable} */ event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("caishen-shell-") && name !== CACHE)
          await caches.delete(name);
      // Start the session-checked request while the worker wakes up.
      await worker.registration.navigationPreload
        ?.enable()
        .catch(() => undefined);
      await worker.clients.claim();
    })(),
  );
});

worker.addEventListener("fetch", (/** @type {Fetching} */ event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== worker.location.origin) return;
  if (request.mode === "navigate") {
    if (isShell(url.pathname)) event.respondWith(shellDocument(event));
  } else if (url.pathname.startsWith(ASSETS)) {
    event.respondWith(
      caches
        .open(CACHE)
        .then((cache) => cache.match(request))
        .then((held) => held ?? fetch(request)),
    );
  }
});

/** @param {Fetching} event */
async function shellDocument(event) {
  try {
    return (await event.preloadResponse) ?? (await fetch(event.request));
  } catch (error) {
    const fallback = await caches.match(OFFLINE, { cacheName: CACHE });
    if (fallback) return fallback;
    throw error;
  }
}

// A refresh from another tab can share the one already in progress.
/** @type {Promise<void> | undefined} */
let refreshing;
worker.addEventListener("message", (/** @type {Messaging} */ event) => {
  const data = /** @type {{type?: unknown} | null} */ (event.data);
  if (data?.type !== "refresh") return;
  refreshing ??= refresh(event.source?.id)
    .catch(() => undefined)
    .finally(() => {
      refreshing = undefined;
    });
  event.waitUntil(refreshing);
});

/** @param {string} [clientId] */
async function refresh(clientId) {
  const cache = await caches.open(CACHE);
  if (clientId) await prune(cache, clientId);
  const response = await fetch(OFFLINE, {
    cache: "no-cache",
    credentials: "omit",
  });
  if (response.status === 404 || response.status === 410) return retire();
  // The sign-in page may outlive the worker. Only a confirmed removal
  // retires the cache. On transient errors keep the last complete page.
  const script = await fetch(worker.location.href, {
    method: "HEAD",
    cache: "no-store",
    redirect: "error",
  });
  if (script.status === 404 || script.status === 410) return retire();
  if (
    script.status !== 200 ||
    !response.ok ||
    response.redirected ||
    !(response.headers.get("content-type") ?? "").includes("text/html") ||
    (response.headers.get("cache-control") ?? "").includes("no-store")
  )
    throw new Error("The offline page is unavailable for caching.");
  const html = await response.clone().text();
  await Promise.all(
    assetsIn(html).map(async (asset) => {
      if (await cache.match(asset)) return;
      const file = await fetch(asset, { credentials: "omit" });
      if (!file.ok) throw new Error(`${asset} answered ${file.status}`);
      await cache.put(asset, file);
    }),
  );
  const held = await cache.match(OFFLINE);
  if (!held || (await held.text()) !== html) await cache.put(OFFLINE, response);
}

// The server has withdrawn this worker: a build without the launch cache is
// live, by a rollback or by removing this file. Nothing kept here belongs
// to it, so the worker and its cache leave the device.
async function retire() {
  for (const name of await caches.keys())
    if (name.startsWith("caishen-shell-")) await caches.delete(name);
  await worker.registration.unregister();
}

/** @param {string} html */
function assetsIn(html) {
  const found = new Set(
    [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)].map(
      ([, url = ""]) => url.replaceAll("&amp;", "&"),
    ),
  );
  return [...found];
}

// The requesting page has finished loading. Another tab may still need
// its old scripts, so only prune on a solo launch, before replacing any
// documents. A concurrent navigation can still use the entire old build.
/**
 * @param {Cache} cache
 * @param {string} clientId
 */
async function prune(cache, clientId) {
  const tabs = await worker.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  if (
    tabs.some(
      (tab) => tab.id !== clientId && isShell(new URL(tab.url).pathname),
    )
  )
    return;
  const document = await cache.match(OFFLINE);
  const keep = new Set(
    document
      ? assetsIn(await document.text()).map(
          (asset) => new URL(asset, worker.location.origin).href,
        )
      : [],
  );
  for (const request of await cache.keys()) {
    const url = new URL(request.url);
    if (url.pathname.startsWith(ASSETS) && !keep.has(url.href))
      await cache.delete(request);
  }
}
