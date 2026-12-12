// Caishen's launch cache. The app shell is a static document that shows a
// person's budget from rows kept in their browser (ADR 0006), so opening
// it needs nothing from the server but the document and the files it
// names. This worker keeps those on the device: a returning visit paints
// from the cache, with no connection, a slow one, or a fast one alike.
//
// The cache holds shell documents and exactly the files they reference,
// and nothing about any person: documents are fetched without cookies.
// The page asks for a refresh after every load (launch-cache.ts), so a
// deploy reaches a device on the visit after the one that downloaded it.
// A document is replaced only once every file it names is cached, so what
// the cache serves always loads whole, whatever the server has moved on to.
// A build the server refuses as too old empties the cache itself, so its
// reload comes from the network.
//
// Removing this file retires the worker: each refresh asks the server for
// it, and when the server no longer has it (a rollback too) the worker
// unregisters and empties the cache, so that device's next visit loads
// from the network again. Remove launch-cache.ts with it, never alone.

// The project checks this file as page code, where `self` is a window, so
// the few things only a worker has are described here.
/**
 * @typedef {Event & { waitUntil(work: Promise<unknown>): void }} Extendable
 * @typedef {Extendable & { addRoutes?(rules: object[]): Promise<void> }} Installing
 * @typedef {Extendable & { request: Request, respondWith(answer: Promise<Response>): void }} Fetching
 * @typedef {Extendable & { data: unknown }} Messaging
 * @typedef {object} Worker
 * @property {Location} location
 * @property {() => Promise<void>} skipWaiting
 * @property {{ claim(): Promise<void> }} clients
 * @property {{ unregister(): Promise<boolean> }} registration
 * @property {(type: string, listener: (event: any) => void) => void} addEventListener
 */
const worker = /** @type {Worker} */ (/** @type {unknown} */ (self));
// Only browsers with routes (see install) are asked to build one.
const Pattern = /** @type {new (parts: Record<string, string>) => object} */ (
  /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (self))
    .URLPattern
);

const CACHE = "caishen-shell-v1";
const ROOT = "/app";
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
            // A reload asks the server, which the fetch handler knows how
            // to tell; it is running whenever a page was just loaded.
            condition: {
              requestMode: "navigate",
              urlPattern: new Pattern({
                pathname: `${ROOT}{/*}?`,
                search: "",
                baseURL: worker.location.origin,
              }),
              runningStatus: "not-running",
            },
            source: { cacheName: CACHE },
          },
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
  void worker.skipWaiting();
});

worker.addEventListener("activate", (/** @type {Extendable} */ event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("caishen-shell-") && name !== CACHE)
          await caches.delete(name);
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
    if (isShell(url.pathname)) event.respondWith(shellDocument(request, url));
  } else if (url.pathname.startsWith(ASSETS)) {
    event.respondWith(
      caches
        .open(CACHE)
        .then((cache) => cache.match(request))
        .then((held) => held ?? fetch(request)),
    );
  }
});

// A shell document: the cached one, whatever query the address carries,
// since the document is the same for all of them. A reload asks the server
// first, and falls back to the cache without a connection.
/**
 * @param {Request} request
 * @param {URL} url
 */
async function shellDocument(request, url) {
  const cache = await caches.open(CACHE);
  const reload = request.cache === "reload" || request.cache === "no-cache";
  if (!reload) {
    const held = await cache.match(url.pathname);
    if (held) return held;
  }
  try {
    return await fetch(request);
  } catch (error) {
    const held = await cache.match(url.pathname);
    if (held) return held;
    throw error;
  }
}

// One refresh at a time: two tabs opening together ask twice.
let refreshing = Promise.resolve();

worker.addEventListener("message", (/** @type {Messaging} */ event) => {
  const data = /** @type {{ type?: unknown, pathname?: unknown } | null} */ (
    event.data
  );
  const pathname = data?.pathname;
  if (data?.type !== "refresh" || typeof pathname !== "string") return;
  if (!isShell(pathname)) return;
  refreshing = refreshing.then(() => refresh(pathname)).catch(() => undefined);
  event.waitUntil(refreshing);
});

// Brings the cache up to what the server has now: the document just opened,
// the shell's root, and every document cached before, so they all stay on
// one build.
/** @param {string} pathname */
async function refresh(pathname) {
  const cache = await caches.open(CACHE);
  const held = (await cache.keys())
    .map((request) => new URL(request.url).pathname)
    .filter(isShell);
  const changes = [];
  for (const path of new Set([pathname, ROOT, ...held])) {
    const change = await documentChange(cache, path);
    if (change) changes.push(change);
  }
  // Asked after the documents, and nothing is kept until it answers: the
  // cache only ever holds documents from a server that still has this
  // worker, which are the ones that ask for the next refresh. A document
  // from a build without the launch cache never would, and this device
  // would open that build from then on.
  const wanted = await served();
  if (wanted === false) return retire();
  if (!wanted) return;
  for (const change of changes) await change();
  await prune(cache);
}

/**
 * What a refresh should do to the cached document at `path`: nothing when
 * the server has the same one, can't be reached, or answers with something
 * that isn't a document to keep.
 *
 * @param {Cache} cache
 * @param {string} path
 * @returns {Promise<(() => Promise<unknown>) | undefined>}
 */
async function documentChange(cache, path) {
  let response;
  try {
    // Without cookies: the cached document must be the one anyone gets.
    response = await fetch(path, { cache: "no-cache", credentials: "omit" });
  } catch {
    return;
  }
  // An address the app no longer has.
  if (response.status === 404 || response.status === 410)
    return () => cache.delete(path);
  if (
    !response.ok ||
    response.redirected ||
    !(response.headers.get("content-type") ?? "").includes("text/html") ||
    // Rendered for this one request, as the shell was before it was static.
    (response.headers.get("cache-control") ?? "").includes("no-store")
  )
    return;
  const html = await response.clone().text();
  try {
    // Files are named for their content, so one is right for any build and
    // can be kept before its document is.
    await Promise.all(
      assetsIn(html).map(async (asset) => {
        if (await cache.match(asset)) return;
        const file = await fetch(asset, { credentials: "omit" });
        if (!file.ok) throw new Error(`${asset} answered ${file.status}`);
        await cache.put(asset, file);
      }),
    );
  } catch {
    // Keep the document whose files are all here.
    return;
  }
  const held = await cache.match(path);
  if (held && (await held.text()) === html) return;
  return () => cache.put(path, response);
}

// Whether the server still has this worker: true, false, or undefined when
// it can't be asked.
async function served() {
  try {
    const { status } = await fetch(worker.location.href, {
      method: "HEAD",
      cache: "no-store",
    });
    if (status === 404 || status === 410) return false;
    return status === 200 ? true : undefined;
  } catch {
    return undefined;
  }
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

// Drops files no cached document names, which is what a deploy leaves.
/** @param {Cache} cache */
async function prune(cache) {
  const keep = new Set();
  const requests = await cache.keys();
  for (const request of requests) {
    if (!isShell(new URL(request.url).pathname)) continue;
    const document = await cache.match(request);
    if (!document) continue;
    for (const asset of assetsIn(await document.text()))
      keep.add(new URL(asset, worker.location.origin).href);
  }
  for (const request of requests) {
    const url = new URL(request.url);
    if (url.pathname.startsWith(ASSETS) && !keep.has(url.href))
      await cache.delete(request);
  }
}
