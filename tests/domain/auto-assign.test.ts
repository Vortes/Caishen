import assert from "node:assert/strict";
import test from "node:test";
import {
  optionAmount,
  overfunded,
  pastAmounts,
  planAutoAssign,
  type AutoAssignCategory,
} from "../../src/domain/auto-assign";
import type { Target } from "../../src/domain/engine";

const month = "2026-10";

function target(fields: Partial<Target> & Pick<Target, "cadence">): Target {
  return {
    behavior: "contribution",
    amount: 0,
    startMonth: "2026-01",
    snoozedMonths: [],
    ...fields,
  };
}

function category(
  id: string,
  fields: Partial<AutoAssignCategory> & {
    needed?: number;
    required?: number;
    snoozed?: boolean;
    dueMonth?: string;
  } = {},
): AutoAssignCategory {
  const { needed = 0, required, snoozed = false, dueMonth, ...rest } = fields;
  return {
    id,
    assigned: 0,
    available: 0,
    history: { assigned: [], spent: [] },
    ...rest,
    targetProgress: rest.target
      ? {
          needed,
          required: required ?? (rest.assigned ?? 0) + needed,
          snoozed,
          dueMonth,
        }
      : undefined,
  };
}

const ids = (plan: ReturnType<typeof planAutoAssign>) =>
  plan.changes.map((change) => `${change.categoryId}:${change.amount}`);

void test("underfunded funds overspending, then dated, end-of-month, future and card targets", () => {
  const scope = [
    category("card", {
      pairedAccountId: "amex",
      target: target({ cadence: "card-monthly", amount: 5000 }),
      needed: 5000,
    }),
    category("trip", {
      target: target({
        cadence: "custom",
        amount: 300000,
        dueDate: "2027-04-01",
      }),
      needed: 25000,
      dueMonth: "2027-04",
    }),
    category("insurance", {
      target: target({
        cadence: "yearly",
        amount: 108000,
        dueDate: "2027-01-15",
      }),
      needed: 18000,
      dueMonth: "2027-01",
    }),
    category("household", {
      target: target({ cadence: "monthly", amount: 15000 }),
      needed: 15000,
    }),
    category("phone", {
      target: target({ cadence: "monthly", amount: 6500, monthDay: 24 }),
      needed: 6500,
    }),
    category("netflix", {
      target: target({ cadence: "monthly", amount: 1549, monthDay: 23 }),
      needed: 1549,
    }),
    category("dining", { available: -8015 }),
  ];
  const plan = planAutoAssign({
    option: "underfunded",
    scope,
    readyToAssign: 1_000_000,
    month,
  });
  assert.deepEqual(ids(plan), [
    "dining:8015",
    "netflix:1549",
    "phone:6500",
    "household:15000",
    "insurance:18000",
    "trip:25000",
    "card:5000",
  ]);
  assert.equal(optionAmount("underfunded", scope), 79064);
});

void test("underfunded stops when Ready to Assign runs out and reports the shortfall", () => {
  const scope = [
    category("phone", {
      target: target({ cadence: "monthly", amount: 6500, monthDay: 24 }),
      needed: 6500,
    }),
    category("rent", {
      target: target({ cadence: "monthly", amount: 200000, monthDay: 1 }),
      needed: 200000,
    }),
  ];
  const plan = planAutoAssign({
    option: "underfunded",
    scope,
    readyToAssign: 100000,
    month,
  });
  assert.deepEqual(ids(plan), ["rent:100000"]);
  assert.equal(plan.short, 106500);
});

void test("underfunded includes what's still to fund for your partner", () => {
  const scope = [
    category("rent", {
      target: target({ cadence: "monthly", amount: 150000 }),
      needed: 150000,
    }),
    category("anna", { available: 3000, stillToFund: 1000 }),
  ];

  assert.equal(optionAmount("underfunded", scope), 151000);
  assert.deepEqual(
    ids(
      planAutoAssign({
        option: "underfunded",
        scope,
        readyToAssign: 500,
        month,
      }),
    ),
    // Rent's end-of-month target comes before what's still to fund.
    ["rent:500"],
  );
});

void test("a red partner's envelope is underfunded by its overspending plus what's still to fund", () => {
  // Alan paid Anna $60 with nothing set aside and still owes her $40.
  const scope = [category("anna", { available: -6000, stillToFund: 4000 })];

  assert.equal(optionAmount("underfunded", scope), 10000);
  assert.deepEqual(
    ids(
      planAutoAssign({
        option: "underfunded",
        scope,
        readyToAssign: 50000,
        month,
      }),
    ),
    ["anna:10000"],
  );
});

void test("what's still to fund for your partner comes after dated targets, like a card payment", () => {
  const rent = category("rent", {
    target: target({ cadence: "monthly", amount: 150000, monthDay: 1 }),
    needed: 150000,
  });
  const groceries = category("groceries", {
    target: target({ cadence: "monthly", amount: 5000 }),
    needed: 5000,
  });
  const plan = (anna: AutoAssignCategory, readyToAssign: number) =>
    ids(
      planAutoAssign({
        option: "underfunded",
        scope: [anna, rent, groceries],
        readyToAssign,
        month,
      }),
    );

  assert.deepEqual(
    plan(category("anna", { available: 3000, stillToFund: 1000 }), 155500),
    ["rent:150000", "groceries:5000", "anna:500"],
  );
  // A red envelope's overspending still comes first.
  assert.deepEqual(
    plan(category("anna", { available: -6000, stillToFund: 4000 }), 163000),
    ["anna:8000", "rent:150000", "groceries:5000"],
  );
});

void test("weekly targets are funded one week at a time between other due dates", () => {
  // October 2026 Saturdays fall on the 3rd, 10th, 17th, 24th and 31st.
  const plan = (assigned: number, needed: number, readyToAssign: number) =>
    planAutoAssign({
      option: "underfunded",
      readyToAssign,
      month,
      scope: [
        category("groceries", {
          target: target({ cadence: "weekly", amount: 10000, weekday: 6 }),
          assigned,
          available: 13190,
          needed,
        }),
        category("netflix", {
          target: target({ cadence: "monthly", amount: 1549, monthDay: 23 }),
          needed: 1549,
        }),
      ],
    });
  assert.deepEqual(ids(plan(40_000, 10_000, 50_000)), [
    "netflix:1549",
    "groceries:10000",
  ]);
  const limited = plan(20_000, 30_000, 11_549);
  assert.deepEqual(ids(limited), ["groceries:10000", "netflix:1549"]);
  assert.equal(limited.short, 20_000);
});

void test("overspent categories with a target are covered and fully funded", () => {
  const scope = [
    category("apartment", {
      target: target({ cadence: "monthly", amount: 15000 }),
      assigned: 13701,
      available: -1299,
      needed: 1299,
    }),
    category("groceries", {
      target: target({ cadence: "monthly", amount: 5000 }),
      assigned: 3000,
      available: -500,
      needed: 2000,
    }),
    category("fuel", {
      target: target({ cadence: "monthly", amount: 5000 }),
      assigned: 4500,
      available: -1000,
      needed: 500,
    }),
    category("dining", { assigned: 0, available: -500 }),
  ];
  assert.equal(optionAmount("underfunded", scope), 4799);
  const plan = planAutoAssign({
    option: "underfunded",
    scope,
    readyToAssign: 4799,
    month,
  });
  assert.deepEqual(ids(plan), [
    "apartment:1299",
    "groceries:2000",
    "fuel:1000",
    "dining:500",
  ]);
});

void test("snoozed targets and categories without one are skipped unless overspent", () => {
  const scope = [
    category("loan", {
      target: target({ cadence: "monthly", amount: 20333 }),
      snoozed: true,
      available: 20333,
    }),
    category("gifts", { available: 4500 }),
    category("groceries", {
      target: target({ cadence: "monthly", amount: 5000 }),
      snoozed: true,
      available: -725,
    }),
  ];
  const plan = planAutoAssign({
    option: "underfunded",
    scope,
    readyToAssign: 100000,
    month,
  });
  assert.deepEqual(ids(plan), ["groceries:725"]);
});

void test("averages start at the first active month and exclude the current month", () => {
  const dining = category("dining", {
    history: {
      assigned: [0, 0, 25000, 30000, 30000, 25000],
      spent: [0, 4210, 28840, 26115, 30120, 31120],
    },
  });
  assert.deepEqual(pastAmounts(dining), {
    lastAssigned: 25000,
    lastSpent: 31120,
    averageAssigned: 27500,
    averageSpent: 24081,
  });
});

const historyOptions = [
  ["assigned-last-month", 192_814],
  ["spent-last-month", 194_000],
  ["average-assigned", 191_907],
  ["average-spent", 192_000],
] as const;

void test("history options release money before funding increases", () => {
  const scope = [
    category("rent", {
      history: { assigned: [191_000, 192_814], spent: [190_000, 194_000] },
    }),
    category("gifts", {
      assigned: 5000,
      available: 5000,
      history: { assigned: [0, 0], spent: [0, 0] },
    }),
  ];
  for (const [option, amount] of historyOptions) {
    assert.equal(optionAmount(option, scope), amount, option);
    for (const order of [scope, [...scope].reverse()]) {
      const plan = planAutoAssign({
        option,
        scope: order,
        readyToAssign: 190_000,
        month,
      });
      assert.deepEqual(ids(plan), ["gifts:-5000", `rent:${amount}`], option);
      assert.equal(plan.short, 0, option);
    }
  }
});

void test("money already spent stays assigned", () => {
  const scope = [category("dining", { assigned: 25427, available: 0 })];
  const plan = planAutoAssign({
    option: "reset-assigned",
    scope,
    readyToAssign: 0,
    month,
  });
  assert.deepEqual(plan.changes, []);
  assert.equal(plan.stuck, 25427);
});

void test("reduce overfunding returns what is assigned beyond the target", () => {
  const scope = [
    category("iphone", {
      target: target({
        cadence: "custom",
        amount: 109900,
        dueDate: "2027-07-01",
      }),
      assigned: 8000,
      available: 13229,
      required: 5229,
    }),
    category("snoozed", {
      target: target({ cadence: "monthly", amount: 1000 }),
      snoozed: true,
      assigned: 3000,
      available: 2000,
      required: 1000,
    }),
  ];
  assert.equal(overfunded(scope[0]!), 2771);
  assert.equal(overfunded(scope[1]!), 2000);
  const plan = planAutoAssign({
    option: "reduce-overfunding",
    scope,
    readyToAssign: 0,
    month,
  });
  assert.deepEqual(ids(plan), ["iphone:-2771", "snoozed:-2000"]);
});

void test("history options skip categories with no earlier month", () => {
  const scope = [category("new", { assigned: 5000, available: 5000 })];
  for (const [option] of historyOptions) {
    const plan = planAutoAssign({ option, scope, readyToAssign: 0, month });
    assert.deepEqual(plan.changes, [], option);
  }
});

void test("resets show the money they return to Ready to Assign", () => {
  const scope = [
    category("dining", { assigned: 25427, available: 10000 }),
    category("gifts", { assigned: 3000, available: 8000 }),
    category("groceries", { assigned: 5000, available: -2000 }),
  ];
  assert.equal(optionAmount("reset-available", scope), 18000);
  assert.equal(optionAmount("reset-assigned", scope), 13000);
  for (const option of ["reset-available", "reset-assigned"] as const) {
    const freed = -planAutoAssign({
      option,
      scope,
      readyToAssign: 0,
      month,
    }).changes.reduce((total, change) => total + change.amount, 0);
    assert.equal(optionAmount(option, scope), freed);
  }
});
