import { expect, test } from "@playwright/test";

test("signed-out API requests cannot read a budget", async ({ request }) => {
  const response = await request.get(
    `/api/trpc/budget.state?input=${encodeURIComponent(JSON.stringify({ json: { month: "2026-10" } }))}`,
  );
  expect(response.status()).toBe(401);
});

test("a Clerk webhook without a signature is rejected", async ({ request }) => {
  // playwright.config.ts starts this server with the fixture's signing
  // secret, so only deliveries signed with it are accepted.
  const response = await request.post("/api/webhooks/clerk", {
    data: { type: "user.created", data: { id: "user_unverified" } },
  });
  expect(response.status()).toBe(400);
  expect(await response.json()).toEqual({
    error: "Invalid Clerk webhook request.",
  });
});
