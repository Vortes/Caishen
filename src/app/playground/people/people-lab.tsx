"use client";

import { useState } from "react";
import { money } from "~/components/app-shell/model";
import { Button } from "~/components/ui/button";
import { Popover } from "~/components/ui/popover";
import {
  SearchListChoices,
  type SearchListOption,
} from "~/components/ui/search-list";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "~/components/ui/segmented-control";
import styles from "~/components/playground/playground.module.css";

const demo: SearchListOption[] = [
  { value: "jordan", label: "Jordan", tag: "On Caishen", amount: -90382 },
  { value: "mom", label: "Mom", amount: 2450 },
  { value: "sam", label: "Sam", amount: 0 },
];
const worst: SearchListOption[] = [
  {
    value: "long",
    label:
      "Aleksandra Wiśniewska-Kowalczyk — Northwind International Research and Development",
    tag: "On Caishen",
    amount: -123456789,
  },
  { value: "cjk", label: "株式会社北風国際研究開発センター", amount: 98765432 },
  { value: "one", label: "J", amount: 0 },
  { value: "emoji", label: "👩🏽‍🔬 Zoë Nguyễn", amount: 1 },
  {
    value: "email",
    label: "bartholomew.fitzgerald@northwind-industries-holdings.example.com",
    amount: -1,
  },
];
const many = Array.from({ length: 1000 }, (_, index) => ({
  value: `person-${index}`,
  label: `${index % 2 ? "Sam" : "Alex"} ${index + 1}`,
  amount: index % 3 === 0 ? -12500 : index % 3 === 1 ? 0 : 12500,
}));
const datasets: Record<string, SearchListOption[]> = {
  demo,
  worst,
  empty: [],
  many,
};

// The playground layout is development-only. This exercises the production
// primitive with fixture props and never reads or writes a household.
export function PeopleLab({ initialData }: { initialData?: string }) {
  const [data, setData] = useState(
    initialData && Object.hasOwn(datasets, initialData) ? initialData : "demo",
  );
  const [result, setResult] = useState("No amount chosen");
  const options = datasets[data]!;
  return (
    <main className={styles.column}>
      <h1 className={styles.title}>People picker stress cases</h1>
      <div>
        <SegmentedControl
          aria-label="Fixture data"
          value={data}
          onValueChange={(next) => {
            setData(next);
            setResult("No amount chosen");
            const url = new URL(window.location.href);
            url.searchParams.set("data", next);
            window.history.replaceState(null, "", url);
          }}
        >
          <SegmentedControlItem value="demo">Demo</SegmentedControlItem>
          <SegmentedControlItem value="worst">Worst case</SegmentedControlItem>
          <SegmentedControlItem value="empty">Empty</SegmentedControlItem>
          <SegmentedControlItem value="many">1,000</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <div>
        <Popover
          key={data}
          label="People picker stress cases"
          size="form"
          autoFocus={false}
          trigger={<Button>Open picker</Button>}
        >
          <SearchListChoices
            label="Who is this for"
            placeholder="Find or add a person"
            empty="Type a name to share with someone"
            maxLength={120}
            createNoun="person"
            options={options}
            choices={[
              { value: "half", label: "Half" },
              { value: "full", label: "All" },
            ]}
            choice={(row, value) => {
              const name = row.kind === "option" ? row.option.label : row.name;
              return {
                name: `Share ${value === "half" ? "half" : "all of it"} with ${name}`,
                pressed:
                  value === "half" &&
                  row.kind === "option" &&
                  row.option.value === options[0]?.value,
              };
            }}
            onChoose={(row, value) => {
              const name = row.kind === "option" ? row.option.label : row.name;
              setResult(`${name}: ${money(value === "half" ? 5000 : 10000)}`);
              return null;
            }}
            footer={
              options.length > 0
                ? {
                    label: "Not shared",
                    onSelect: () => {
                      setResult("Nothing shared");
                      return null;
                    },
                  }
                : undefined
            }
          />
        </Popover>
      </div>
      <output aria-live="polite">{result}</output>
    </main>
  );
}
