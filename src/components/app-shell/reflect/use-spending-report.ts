"use client";

import { useEffect, useMemo, useRef } from "react";
import type { BudgetSnapshot } from "~/components/sync/budget-store";
import { useBudgetClient, useBudgetSelector } from "~/components/sync/hooks";
import { personalSpendingEntries } from "~/domain/spending";
import type { ShellData } from "../model";
import { SLOTS } from "./chart-utils";
import {
  buildReport,
  type DrillPath,
  type Grouping,
  type ReflectFilters,
} from "./report";

const confirmed = (snapshot: BudgetSnapshot) => snapshot.confirmedLedger;

export function useSpendingReport({
  data,
  filters,
  path,
  grouping,
  enabled,
}: {
  data: ShellData;
  filters: ReflectFilters;
  path: DrillPath;
  grouping: Grouping;
  enabled: boolean;
}) {
  const { categories, month } = data;
  const client = useBudgetClient();
  const { userId } = client.store;
  const ledger = useBudgetSelector(confirmed);

  // Startup already pulls. On later visits, check for partner changes
  // without making the report wait for the network.
  const wasEnabled = useRef(enabled);
  useEffect(() => {
    if (enabled && !wasEnabled.current) void client.refresh();
    wasEnabled.current = enabled;
  }, [client, enabled]);

  // Keep unconfirmed purchases out of the report. Filters and drill-downs
  // reuse the same entries until the confirmed ledger changes.
  const entries = useMemo(
    () =>
      enabled && ledger ? personalSpendingEntries(ledger, userId) : undefined,
    [enabled, ledger, userId],
  );
  const report = useMemo(
    () =>
      entries
        ? buildReport({
            entries,
            categories,
            filters,
            path,
            grouping,
            month,
            slots: SLOTS,
          })
        : undefined,
    [entries, categories, filters, path, grouping, month],
  );
  return { report, error: undefined };
}

export type SpendingReport = ReturnType<typeof useSpendingReport>;
