import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { toShellData } from "~/components/app-shell/model";
import { BreakdownChart } from "~/components/app-shell/reflect/breakdown-chart";
import { DitherTrends } from "~/components/app-shell/reflect/dither-charts";
import { ReflectFilters } from "~/components/app-shell/reflect/filters";
import { ReflectView } from "~/components/app-shell/reflect/reflect-view";
import {
  buildReport,
  defaultFilters,
  UNCATEGORIZED,
  type DrillPath,
} from "~/components/app-shell/reflect/report";
import { ShellDataProvider } from "~/components/app-shell/shell-data";
import { SurfaceProvider } from "~/components/ui/surface";
import { addMember, projectBook } from "~/domain/engine";
import type { SpendingEntry } from "~/domain/spending";
import { budgetFixture } from "./shell-harness";

const options = {
  grouping: "groups",
  path: {},
  filters: defaultFilters,
  month: { current: "2026-10", start: "2026-10" },
  slots: 6,
} as const;

function purchase(
  categoryId: string | undefined,
  amount: number,
): SpendingEntry {
  return {
    id: categoryId ?? "unassigned",
    transactionId: categoryId ?? "unassigned",
    paidByYou: true,
    accountId: "checking",
    month: "2026-10",
    date: "2026-10-10",
    payee: "Shop",
    amount,
    categoryId,
  };
}

test("group names cannot replace the month label, folded series or another slice’s purchases", () => {
  const categories = [
    "other",
    "label",
    "__proto__",
    "constructor",
    "Food",
    "Bills",
  ].map((group, i) => ({ group, id: String(i), name: `Category ${i}` }));
  const entries = categories.map(({ id }, i) => purchase(id, 600 - 100 * i));
  const report = buildReport({ ...options, categories, entries, slots: 5 });
  const october = report.trend[0]!;
  expect(october.total).toBe(2100);
  expect(october.values).not.toHaveProperty("label");
  expect(report.chartItems.map((item) => item.name)).toEqual([
    "other",
    "label",
    "__proto__",
    "constructor",
    "2 more",
  ]);
  expect(report.chartItems.map(({ id }) => october.values[id])).toEqual([
    600, 500, 400, 300, 300,
  ]);
  expect(report.chartItems.map(({ id }) => report.itemEntries[id])).toEqual([
    [entries[0]],
    [entries[1]],
    [entries[2]],
    [entries[3]],
    [entries[4], entries[5]],
  ]);
});

test("a trends bar drills again on the first click after returning from its purchases", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(360);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const user = userEvent.setup();
  const drill = vi.fn();
  const chart = (path: DrillPath) => {
    const report = buildReport({
      ...options,
      grouping: "categories",
      path,
      categories: [{ id: "gifts", name: "Gifts", group: "Friends" }],
      entries: [purchase("gifts", 800)],
    });
    return (
      <DitherTrends
        items={report.chartItems}
        trend={report.trend}
        average={report.average}
        highlight={{ id: null, set: vi.fn(), drill }}
      />
    );
  };
  const { rerender } = render(chart({}));
  const bar = () =>
    screen.getByRole("img", { name: "Chart" }).querySelector("rect")!;
  await user.click(bar());
  expect(drill).toHaveBeenCalledWith({ categoryId: "gifts" });
  rerender(chart({ categoryId: "gifts" }));
  rerender(chart({}));
  await user.click(bar());
  expect(drill).toHaveBeenCalledTimes(2);
});

test("a real Uncategorized group and purchases without a category drill into separate lists", () => {
  const input = {
    ...options,
    categories: [{ id: "gifts", name: "Gifts", group: "Uncategorized" }],
    entries: [purchase("gifts", 800), purchase(undefined, 300)],
  };
  const report = buildReport(input);
  expect(report.total).toBe(1100);
  expect(report.items.map(({ name, total }) => [name, total])).toEqual([
    ["Uncategorized", 800],
    ["Uncategorized", 300],
  ]);
  const lists = report.items.map(({ drill }) =>
    buildReport({ ...input, path: drill }).items.map(({ name }) => name),
  );
  expect(lists).toEqual([["Gifts"], ["Uncategorized"]]);
});

function shellData(book = budgetFixture()) {
  return toShellData({
    view: projectBook(book, "owner", "2026-10"),
    imports: [],
    connections: [],
  });
}

test("a future budget’s first month is the current month in the loaded report", () => {
  vi.setSystemTime(new Date("2026-09-10T16:00:00Z"));
  const data = shellData();
  const report = buildReport({
    ...options,
    month: data.month,
    categories: data.categories,
    filters: { ...defaultFilters, range: { preset: "this-month" } },
    entries: [purchase("gifts", 900)],
  });
  expect(report.months).toEqual(["2026-10"]);
  expect(report.total).toBe(900);
});

test("a preset before the budget starts stays empty but opens with a valid custom range", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(
    <ShellDataProvider value={shellData()}>
      <SurfaceProvider container={document.body}>
        <ReflectFilters
          filters={{ ...defaultFilters, range: { preset: "last-year" } }}
          onChange={onChange}
        />
      </SurfaceProvider>
    </ShellDataProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Dates: No months" }));
  await user.click(await screen.findByRole("button", { name: "Apply" }));
  expect(onChange).toHaveBeenCalledWith({
    ...defaultFilters,
    range: { preset: "custom", from: "2026-10", to: "2026-10" },
  });
});

function renderEmptyReport(path: DrillPath = {}) {
  const data = shellData();
  const onPath = vi.fn();
  const report = buildReport({
    ...options,
    path,
    grouping: "categories",
    categories: data.categories,
    entries: [],
  });
  render(
    <ShellDataProvider value={data}>
      <ReflectView
        spending={{ report, error: undefined }}
        kind="breakdown"
        grouping="categories"
        filters={defaultFilters}
        path={path}
        onPath={onPath}
        showList
        highlight={{ id: null, set: vi.fn(), drill: onPath }}
        onGroupingChange={vi.fn()}
        onFiltersChange={vi.fn()}
        onOpenTransaction={vi.fn()}
      />
    </ShellDataProvider>,
  );
  return onPath;
}

test("drilling straight into a category leaves a route back to all categories", async () => {
  const user = userEvent.setup();
  const onPath = renderEmptyReport({ categoryId: "gifts" });
  const crumbs = within(
    screen.getByRole("navigation", { name: "Report level" }),
  );
  expect(crumbs.getByText("Gifts").getAttribute("aria-current")).toBe("page");
  await user.click(crumbs.getByRole("button", { name: "All categories" }));
  expect(onPath).toHaveBeenCalledWith({});
});

test("the empty report explains that purchases can count without a category", () => {
  renderEmptyReport();
  expect(
    screen.getByText(/purchases count even without a category/i),
  ).toBeTruthy();
});

test("a tiny positive slice shows less than one percent in the label and center", () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValueOnce(
    new DOMRect(0, 0, 800, 500),
  );
  render(
    <BreakdownChart
      items={[
        { id: "rent", name: "Rent", total: 100000, slot: 0 },
        { id: "tips", name: "Tips", total: 100, slot: 1 },
      ]}
      total={100100}
      itemEntries={{}}
      highlight={{ id: "tips", set: vi.fn(), drill: vi.fn() }}
      afterSkeleton={false}
      onOpenEntry={vi.fn()}
      onSkeletonGone={vi.fn()}
      fill={false}
    />,
  );
  expect(screen.getByText("$1.00 · <1%")).toBeTruthy();
  expect(screen.getByText("<1% of spending")).toBeTruthy();
});

test("a category with the ID uncategorized cannot absorb unassigned purchases", () => {
  const optionsWithPurchases = {
    ...options,
    categories: [{ id: "uncategorized", group: "Food", name: "Groceries" }],
    entries: [purchase("uncategorized", 750), purchase(undefined, 125)],
  };
  const report = buildReport(optionsWithPurchases);
  expect(report.total).toBe(875);
  expect(report.items.map(({ total }) => total)).toEqual([750, 125]);
  const unassigned = buildReport({
    ...optionsWithPurchases,
    filters: { ...defaultFilters, categoryIds: [UNCATEGORIZED] },
    grouping: "categories",
  });
  expect(unassigned.total).toBe(125);
  const transactions = buildReport({
    ...optionsWithPurchases,
    path: unassigned.items[0]!.drill,
  });
  expect(transactions.entries).toEqual([optionsWithPurchases.entries[1]]);
});

test("a shared budget only offers accounts that can contribute to the spending report", async () => {
  const user = userEvent.setup();
  const book = addMember(budgetFixture(), "jordan", "Jordan", "2026-10");
  render(
    <ShellDataProvider value={shellData(book)}>
      <SurfaceProvider container={document.body}>
        <ReflectFilters filters={defaultFilters} onChange={vi.fn()} />
      </SurfaceProvider>
    </ShellDataProvider>,
  );
  await user.click(
    screen.getByRole("button", { name: "Accounts: All accounts" }),
  );
  expect(
    await screen.findByRole("checkbox", { name: "Checking" }),
  ).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: /Paid by Jordan/ })).toBeNull();
});
