import { addMember, createBook, execute } from "../../../src/domain/engine";
import { withPeople } from "../../../src/domain/people";
import type { CommandInput } from "./command";
import { linkedPersonId } from "./people";

const month = "2026-10";

function pairedBook() {
  let book = withPeople(
    addMember(createBook("alan", "Alan", month), "anna", "Anna", month),
  );
  let sequence = 0;
  return {
    get book() {
      return book;
    },
    run: (actorId: string, command: CommandInput) => {
      book = execute(book, actorId, {
        ...command,
        id: `operation-${++sequence}`,
      });
      return book;
    },
  };
}

export function pairedChecking(openingBalance = 100_000) {
  const pair = pairedBook();
  for (const actor of ["alan", "anna"])
    pair.run(actor, {
      type: "account.add",
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance,
    });
  return pair;
}

export function sharedDinner(
  options: { memo?: string; expenseMonth?: string } = {},
) {
  const pair = pairedBook();
  pair.run("anna", {
    type: "account.add",
    accountId: "checking",
    name: "Checking",
    kind: "cash",
    openingBalance: 100_000,
  });
  pair.run("anna", { type: "category.add", categoryId: "food", name: "Food" });
  pair.run("anna", {
    type: "transaction.upsert",
    transactionId: "dinner",
    accountId: "checking",
    date: "2026-10-12",
    amount: -10_000,
    payee: "Noodle House",
    status: "posted",
    categoryId: "food",
    counterpartyShare: {
      accountId: linkedPersonId(pair.book, "anna"),
      amount: 5_000,
    },
    recordedAt: "2026-10-12T20:00:00Z",
    ...options,
  });
  return Object.assign(pair, { entryId: "anna:dinner:dinner" });
}
