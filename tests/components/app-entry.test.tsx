import * as navigation from "next/navigation";
import { NextRequest, type NextFetchEvent } from "next/server";
import { use } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import AppPage from "~/app/app/[[...section]]/page";
import middleware from "~/middleware";

type Session = { userId: string | null };

vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware:
    (
      handle?: (auth: () => Promise<Session>, request: NextRequest) => unknown,
    ) =>
    (request: NextRequest) =>
      handle?.(async () => ({ userId: "owner" }), request),
}));

test("opening home while signed in opens the live app with the requested month", async () => {
  const request = new NextRequest("https://curate.is/?month=2026-09");
  const response = await middleware(request, {} as NextFetchEvent);
  expect(response?.status).toBe(307);
  expect(response?.headers.get("location")).toBe(
    "https://curate.is/app?month=2026-09",
  );
});

test("the initial app HTML shows the sign-in check without the Plan layout", async () => {
  // When Next prerenders /app, the path is known but the query string
  // suspends until the browser takes over.
  vi.spyOn(navigation, "usePathname").mockReturnValue("/app");
  const pending = new Promise<never>(() => undefined);
  vi.spyOn(navigation, "useSearchParams").mockImplementation(
    function useSearchParams() {
      return use(pending);
    },
  );
  const page = await AppPage({ params: Promise.resolve({}) });
  const html = renderToStaticMarkup(page);
  const body = new DOMParser().parseFromString(html, "text/html").body;
  expect(body.textContent).not.toContain("Plan");
  expect(body.textContent).not.toContain("Ready to Assign");
  expect(body.querySelector('[role="status"]')?.textContent).toBe(
    "Checking sign-in…",
  );
});
