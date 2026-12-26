import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TRPCError } from "@trpc/server";
import { expect, test, vi } from "vitest";
import { EmailUnsubscribe } from "~/components/entry/email-unsubscribe";
import { TRPCReactProvider } from "~/trpc/react";
import { componentFetch, type Handlers } from "./component-server";
import { budgetFixture } from "./shell-harness";
import { FakeServer } from "./sync/fake-server";

function openPreferences(handlers: Handlers) {
  vi.stubGlobal(
    "fetch",
    componentFetch(new FakeServer(budgetFixture()), "owner", handlers),
  );
  render(
    <TRPCReactProvider>
      <EmailUnsubscribe token="email-link" />
    </TRPCReactProvider>,
  );
  return userEvent.setup();
}

test("turning off daily mail shows the saved choice even if reads still return the old setting", async () => {
  const user = openPreferences({
    "budget.emailSubscription": () => ({
      enabled: true,
      email: "ow••••••@example.com",
    }),
    "budget.setEmailSubscription": ({ enabled }) => ({ enabled }),
  });
  await user.click(
    await screen.findByRole("button", { name: "Turn off daily emails" }),
  );
  const heading = await screen.findByRole("heading", {
    name: /unsubscribed|back on/,
  });
  expect(heading.textContent).toBe("You’re unsubscribed");
  await user.click(
    screen.getByRole("button", { name: "Turn daily emails back on" }),
  );
  expect(
    await screen.findByRole("heading", { name: "Daily emails are back on" }),
  ).toBeTruthy();
});

test("a temporary failure lets the reader retry while an expired link sends them to settings", async () => {
  let first = true;
  const user = openPreferences({
    "budget.emailSubscription": () => {
      if (!first) throw new TRPCError({ code: "NOT_FOUND" });
      first = false;
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    },
  });
  const failure = await screen.findByRole("heading", {
    name: /doesn’t work|Couldn’t load/,
  });
  expect(failure.textContent).toBe("Couldn’t load your email preferences");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("heading", {
      name: "This link doesn’t work anymore",
    }),
  ).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});
