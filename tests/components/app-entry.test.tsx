import { NextRequest, type NextFetchEvent } from "next/server";
import { expect, test, vi } from "vitest";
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
