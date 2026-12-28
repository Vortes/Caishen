import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { toShellData } from "~/components/app-shell/model";
import { ShellDataProvider } from "~/components/app-shell/shell-data";
import {
  TransactionEntryProvider,
  useTransactionEntryController,
  type TransactionSaver,
} from "~/components/app-shell/transaction-entry";
import { TransactionEditor } from "~/components/app-shell/transaction-form";
import { SurfaceProvider } from "~/components/ui/surface";
import { projectBook, type Command } from "~/domain/engine";
import { budgetFixture } from "./shell-harness";

function Register({ saver }: { saver: TransactionSaver }) {
  const entry = useTransactionEntryController({
    saver,
    reveal: () => undefined,
  });
  const data = toShellData({ view: saver.view, connections: [], imports: [] });
  return (
    <ShellDataProvider value={data}>
      <TransactionEntryProvider value={entry}>
        <SurfaceProvider container={document.body}>
          <button onClick={() => entry.start({ field: "payee" })}>
            Add transaction
          </button>
          <TransactionEditor />
        </SurfaceProvider>
      </TransactionEntryProvider>
    </ShellDataProvider>
  );
}

test("retrying an unchanged blocked transaction later resubmits the original operation", async () => {
  const attempts: Command[] = [];
  const user = userEvent.setup();
  render(
    <Register
      saver={{
        view: projectBook(budgetFixture(), "owner", "2026-10"),
        imports: [],
        save: (command) => {
          attempts.push(structuredClone(command));
          return attempts.length === 1 ? "The budget is still loading" : null;
        },
        saveImport: () => null,
        saveSelection: () => ({ queuedIds: [] }),
        holdOpen: () => () => undefined,
        alert: () => undefined,
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  await user.type(screen.getByLabelText("Payee"), "Market");
  await user.type(
    screen.getByRole("combobox", { name: "Category" }),
    "Gifts{Enter}",
  );
  await user.type(screen.getByLabelText("Outflow"), "12.50");
  const save = screen.getByRole("button", { name: "Save" });
  await user.click(save);
  expect(screen.getByText("The budget is still loading")).toBeTruthy();

  vi.setSystemTime(Date.now() + 60_000);
  await user.click(save);
  expect(screen.queryByRole("form", { name: "New transaction" })).toBeNull();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
});
