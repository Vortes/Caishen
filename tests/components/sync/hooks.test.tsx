import { act, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { createBudgetClient } from "~/components/sync/budget-client";
import {
  BudgetClientProvider,
  useBudgetMonth,
  useBudgetSelector,
  useBudgetClient,
} from "~/components/sync/hooks";
import type { BudgetSnapshot } from "~/components/sync/budget-store";
import { clientBuild } from "~/components/sync/trpc-transport";
import { FakeConnection, FakeServer, household } from "./fake-server";

const pendingCount = (snapshot: BudgetSnapshot) => snapshot.pending.length;

test("components re-render once per change and share one projection per month", async () => {
  const server = new FakeServer(household());
  const connection = new FakeConnection(server, "alex");
  const client = createBudgetClient({
    userId: "alex",
    transport: connection,
    clientBuild,
  });
  await client.ready;
  const renders: string[] = [];
  const projections = new Set<unknown>();
  function Food({ name }: { name: string }) {
    const month = "2026-10";
    const view = useBudgetMonth(month);
    const pending = useBudgetSelector(pendingCount);
    const { run } = useBudgetClient();
    projections.add(view);
    const food = view?.categories.find((item) => item.id === "food");
    renders.push(name);
    return (
      <button
        aria-label={name}
        onClick={() => {
          run(
            {
              type: "assign",
              id: "a1",
              categoryId: "food",
              month,
              amount: 4_200,
            },
            { summary: "Assigned" },
          );
          run(
            {
              type: "assign",
              id: "a2",
              categoryId: "food",
              month,
              amount: 100,
            },
            { summary: "Assigned" },
          );
        }}
      >
        {food?.assigned} {pending}
      </button>
    );
  }
  connection.holding = true;
  render(
    <BudgetClientProvider client={client}>
      <Food name="Plan" />
      <Food name="Inspector" />
    </BudgetClientProvider>,
  );
  expect(projections.size).toBe(1);
  renders.length = 0;
  projections.clear();

  const plan = screen.getByRole("button", { name: "Plan" });
  const inspector = screen.getByRole("button", { name: "Inspector" });
  await act(async () => plan.click());
  // Two commands, one publish, one render each, one projection between them.
  expect(renders.sort()).toEqual(["Inspector", "Plan"]);
  expect(projections.size).toBe(1);
  expect(plan.textContent).toBe("4300 2");
  expect(inspector.textContent).toBe("4300 2");

  connection.holding = false;
  await act(async () => {
    connection.releaseAll();
    await client.idle();
  });
  expect(plan.textContent).toBe("4300 0");
  expect(inspector.textContent).toBe("4300 0");
  client.dispose();
});
