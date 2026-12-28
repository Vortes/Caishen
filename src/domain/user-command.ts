import { budgetDay } from "./calendar-date";
import {
  AccountingError,
  commandSchema,
  type Budget,
  type Command,
} from "~/domain/engine";

export function prepareUserCommand(
  budget: Pick<Budget, "startMonth" | "settings">,
  input: Command,
  now = new Date(),
): Command {
  const command = commandSchema.parse(input);
  const today = budgetDay(budget.settings.timezone, now);
  const datedActivity = [
    "transaction.upsert",
    "counterparty.receive",
    "partner.edit",
    "partner.request",
    "account.add",
    // Its closing adjustment and money move are activity on its date.
    "account.status",
  ].includes(command.type);
  const date =
    command.type === "account.add"
      ? (command.date ?? `${budget.startMonth}-01`)
      : "date" in command
        ? command.date
        : undefined;
  if (datedActivity && date && date > today)
    throw new AccountingError(
      "Record confirmed activity on or before today in your budget's timezone. Future activity cannot create or consume available cash.",
    );
  if (
    command.type === "transaction.upsert" ||
    command.type === "counterparty.receive" ||
    command.type === "partner.edit" ||
    command.type === "partner.settlement.confirm" ||
    command.type === "partner.settlement.reject" ||
    command.type === "transaction.merge" ||
    command.type === "transaction.remove" ||
    command.type === "transaction.reject" ||
    command.type === "transaction.categorize" ||
    command.type === "transaction.categorize.batch" ||
    command.type === "transaction.repayment"
  )
    return { ...command, recordedAt: now.toISOString() };
  return command.type === "target.snooze"
    ? { ...command, currentMonth: today.slice(0, 7) }
    : command;
}
