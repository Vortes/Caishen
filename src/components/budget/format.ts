import { budgetDay } from "~/domain/calendar-date";

export function currentMonth(timezone?: string) {
  return today(timezone).slice(0, 7);
}
export function today(timezone = "America/Los_Angeles") {
  return budgetDay(timezone);
}

// A formatter captures the system timezone at construction. Copy the local
// noon calendar date into UTC so labels follow later timezone changes.
function localDateFormatter(options: Intl.DateTimeFormatOptions) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    ...options,
    timeZone: "UTC",
  });
  return (value: string) => {
    const date = new Date(`${value}T12:00:00`);
    const day = new Date(0);
    day.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());
    // toLocaleDateString handles invalid dates without throwing.
    return Number.isNaN(day.getTime())
      ? date.toLocaleDateString("en-US", options)
      : formatter.format(day);
  };
}

export const shortDay = localDateFormatter({ month: "short", day: "numeric" });
const monthLabel = localDateFormatter({ month: "long", year: "numeric" });
const shortMonthLabel = localDateFormatter({ month: "short", year: "numeric" });
const monthOnly = localDateFormatter({ month: "short" });

export function monthName(month: string) {
  return monthLabel(`${month}-15`);
}
export function shortMonth(month: string, includeYear = true) {
  const format = includeYear ? shortMonthLabel : monthOnly;
  return format(`${month}-15`);
}
export function moveMonth(month: string, delta: number) {
  const date = new Date(`${month}-15T12:00:00`);
  date.setMonth(date.getMonth() + delta);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}
// Adds thousands separators to each number in a typed amount, including the
// numbers in a calculation like 1200*12; text with anything else is left as
// typed for the parsers to judge.
export function groupThousands(input: string) {
  const plain = input.replace(/,/g, "");
  if (!/^[-+−*/×÷^()\d.\s]*$/.test(plain)) return input;
  return plain.replace(
    /(^|[^.\d])(\d+)/g,
    (_, before: string, whole: string) =>
      before + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ","),
  );
}
// Where the caret goes once groupThousands has added or moved separators:
// after as many characters other than separators as it had before it.
export function caretAfterSameDigit(text: string, at: number, grouped: string) {
  const before = text.slice(0, at).replace(/,/g, "").length;
  let caret = 0;
  for (let seen = 0; caret < grouped.length && seen < before; caret++)
    if (grouped[caret] !== ",") seen++;
  return caret;
}
export function newId() {
  return crypto.randomUUID();
}

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

export function formatMoney(cents: number) {
  return currency.format(cents / 100);
}
