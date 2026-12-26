"use client";

import { Button } from "~/components/ui/button";
import { views, type PlanView } from "./plan-view";
import { useShellData } from "./shell-data";
import styles from "./shell.module.css";

// The view chips above the plan. Picking the selected view again goes back
// to every category, as in YNAB.
export function PlanViews({
  value,
  onChange,
}: {
  value: PlanView | null;
  onChange: (value: PlanView | null) => void;
}) {
  const { categories } = useShellData();
  return (
    <div className={styles.views} role="group" aria-label="Plan views">
      <Button
        size="sm"
        aria-pressed={value === null}
        onClick={() => onChange(null)}
      >
        All
      </Button>
      {views.map((view) => {
        const matches = categories.filter(view.matches);
        const count = matches.length;
        // Overspent stays while it's selected, so covering the last one
        // doesn't pull the view out from under you.
        if (view.id === "overspent" && count === 0 && value !== "overspent")
          return null;
        // Cash overspending takes priority over credit overspending.
        const state =
          view.id === "overspent" && count > 0
            ? matches.some((category) => category.funding === "overspent")
              ? "overspent"
              : "credit"
            : undefined;
        return (
          <Button
            size="sm"
            key={view.id}
            aria-pressed={value === view.id}
            onClick={() => onChange(value === view.id ? null : view.id)}
          >
            {view.label}
            <span className={styles.chipCount} data-state={state}>
              {count}
            </span>
          </Button>
        );
      })}
    </div>
  );
}
