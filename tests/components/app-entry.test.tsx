import * as navigation from "next/navigation";
import { NextRequest, type NextFetchEvent } from "next/server";
import { use } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import AppPage from "~/app/app/[[...section]]/page";
import middleware from "~/middleware";

type Session = { userId: string | null };

const session = vi.hoisted(() => vi.fn<() => Promise<Session>>());

vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware:
    (
      handle?: (auth: () => Promise<Session>, request: NextRequest) => unknown,
    ) =>
    (request: NextRequest) =>
      handle?.(session, request),
}));

test("opening home while signed in opens the live app with the requested month", async () => {
  session.mockResolvedValue({ userId: "owner" });
  const request = new NextRequest("https://curate.is/?month=2026-09");
  const response = await middleware(request, {} as NextFetchEvent);
  expect(response?.status).toBe(307);
  expect(response?.headers.get("location")).toBe(
    "https://curate.is/app?month=2026-09",
  );
});

async function initialApp(path: string, userId: string | null) {
  session.mockResolvedValue({ userId });
  const request = new NextRequest(new URL(path, "https://curate.is"));
  const response = await middleware(request, {} as NextFetchEvent);
  expect(response?.status).toBe(200);
  expect(response?.headers.has("location")).toBe(false);
  const rewrite = response?.headers.get("x-middleware-rewrite");
  if (!rewrite) expect(response?.headers.get("x-middleware-next")).toBe("1");
  const destination = new URL(rewrite ?? request.url);
  const section = destination.pathname.split("/").slice(2);
  // When Next prerenders /app, the path is known but the query string
  // suspends until the browser takes over.
  vi.spyOn(navigation, "usePathname").mockReturnValue(destination.pathname);
  const pending = new Promise<never>(() => undefined);
  vi.spyOn(navigation, "useSearchParams").mockImplementation(
    function useSearchParams() {
      return use(pending);
    },
  );
  const page = await AppPage({ params: Promise.resolve({ section }) });
  const html = renderToStaticMarkup(page);
  return new DOMParser().parseFromString(html, "text/html").body;
}

test("a signed-out app request shows sign-in in the first HTML without a budget layout", async () => {
  const body = await initialApp("/app?month=2026-09", null);
  const login = body.querySelector('main[aria-label="Sign in"]');
  expect(login?.querySelector('[role="status"]')?.textContent).toBe(
    "Loading sign-in…",
  );
  expect(body.querySelector('a[href^="/sign-in"]')).toBeNull();
  expect(body.textContent).not.toContain("Plan");
  expect(body.textContent).not.toContain("Ready to Assign");
  expect(body.querySelector('[aria-busy="true"]')).toBeNull();
});

test("signed-in requests start with the skeleton for the requested screen", async () => {
  for (const [path, label] of [
    ["/app", "Ready to Assign"],
    ["/app/accounts", "Working balance"],
    ["/app/settings/people", "People"],
  ] as const) {
    const body = await initialApp(path, "owner");
    expect(body.querySelector('[role="status"]')?.textContent).toBe(
      "Opening your budget…",
    );
    expect(body.querySelector('[aria-busy="true"]')?.textContent).toContain(
      label,
    );
    expect(body.querySelector('main[aria-label="Sign in"]')).toBeNull();
  }
});
