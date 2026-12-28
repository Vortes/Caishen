export function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

let lastZone: { timezone: string; formatter: Intl.DateTimeFormat } | undefined;

function budgetDayFormatter(timezone: string) {
  // An omitted zone would capture the current system timezone.
  if (typeof timezone === "string" && lastZone?.timezone === timezone)
    return lastZone.formatter;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  lastZone = { timezone, formatter };
  return formatter;
}

export function budgetDay(timezone: string, now = new Date()): string {
  const parts = budgetDayFormatter(timezone).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((value) => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
