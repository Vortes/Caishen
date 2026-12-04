"use client";

import { UsersIcon } from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";
import { readAmount, sameAmount } from "~/components/budget/amount";
import { AmountInput } from "~/components/ui/amount-input";
import { PopoverSteps } from "./popover-steps";
import { Popover } from "~/components/ui/popover";
import {
  SearchListChoiceEditor,
  SearchListChoices,
  type SearchListRow,
} from "~/components/ui/search-list";
import { keepShare } from "~/components/transactions/transaction-share";
import { halfOf, shareBasis, type ShareBasis } from "~/domain/counterparty";
import type { CounterpartyShare } from "~/domain/engine";
import { money } from "./model";
import { usePeople } from "./people";
import styles from "./share.module.css";

// Who a line's cost is for: nobody else, or one person, for half of it,
// all of it, or an amount. Every person is picked the same way.

// Who a share can be with, and the name each share goes by.
export function useShareParties() {
  const { view, people, partner, nameOf, addPerson } = usePeople();
  const who = (share: CounterpartyShare) => nameOf(share.accountId);
  return { view, people, partner, who, addPerson };
}

// Which of the three ways a share stands at, if there is one.
function basisOf(
  share: CounterpartyShare | null | undefined,
  amount: number,
): ShareBasis | null {
  return share?.amount
    ? shareBasis({ amount, counterpartyShare: share })
    : null;
}

export { keepShare } from "~/components/transactions/transaction-share";

export function ShareLabel({
  share,
  name,
}: {
  share?: CounterpartyShare | null;
  // Who it's with, when that isn't the share's own person: several
  // people's shares on one split.
  name?: string;
}) {
  const { who } = useShareParties();
  if (!share?.amount) return null;
  return (
    <>
      <UsersIcon size={12} aria-hidden className={styles.shareIcon} />
      <span className={styles.shareWho}>{name ?? who(share)}</span>
      <span className={styles.shareAmount}>{money(share.amount)}</span>
    </>
  );
}

// The popover that opens from a Share cell. Half and All apply at once;
// Custom turns into an amount first, and Not shared clears a share there
// is. onChange returns why the share can't apply, which keeps the popover
// open.
export function ShareMenu({
  amount,
  share,
  saved,
  skipped,
  align,
  onChange,
  children,
}: {
  // The line's amount, unsigned, in cents.
  amount: number;
  share?: CounterpartyShare | null;
  // The share as last saved, which "Not shared" writes off.
  saved?: CounterpartyShare | null;
  // The person whose half the trigger's cell already offered in one click.
  skipped?: string;
  // "end" for a trigger at the far edge of its cell.
  align?: "start" | "end";
  onChange: (share: CounterpartyShare | null) => string | null;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label="Who this is for"
      trigger={children}
      open={open}
      onOpenChange={setOpen}
      align={align}
      size="form"
      arrow
      // The search takes focus itself.
      autoFocus={false}
    >
      <ShareChoices
        key={String(open)}
        amounts={[amount]}
        share={share}
        saved={saved}
        skipped={skipped}
        onChange={(next) => {
          const failure = onChange(next);
          if (!failure) setOpen(false);
          return failure;
        }}
      />
    </Popover>
  );
}

// The longest name person.add takes.
const PERSON_NAME_MAX = 120;

const CHOICES: readonly { value: ShareBasis; label: string }[] = [
  { value: "half", label: "Half" },
  { value: "full", label: "All" },
  { value: "fixed", label: "Custom" },
];
const CHOICE_NAME: Record<ShareBasis, string> = {
  half: "half",
  full: "all of it",
  fixed: "a custom amount",
};

// People down by name, searched by typing, and on the highlighted one the
// ways to share: half, all, or a custom amount typed in place. A typed name
// nobody has is a New row, and the person is added only once a share
// applies. Not shared, under the people, clears a share there is.
export function ShareChoices({
  confirmation,
  amounts,
  share,
  saved,
  clearable = false,
  skipped,
  onChange,
}: {
  confirmation?: ReactNode;
  amounts: number[];
  share?: CounterpartyShare | null;
  saved?: CounterpartyShare | null;
  // Some of several lines have a share that Not shared would clear.
  clearable?: boolean;
  // The person whose half was offered in one click before this opened, and
  // passed over. That one choice isn't offered again, and they follow
  // everyone else.
  skipped?: string;
  onChange: (
    share: CounterpartyShare | null,
    basis: ShareBasis,
  ) => string | null;
}) {
  const { people, partner, addPerson } = useShareParties();
  const amount = Math.min(...amounts);
  const multiple = amounts.length > 1;
  const half = halfOf(amount);
  // A line with no amount yet has no half or whole to share; only an
  // amount typed here can be the share.
  const sized = multiple || amount > 0;
  const current = basisOf(share, amount);
  // Whoever has the share leads the list.
  const holder = current ? share!.accountId : undefined;
  const first = holder ?? "";
  const last = holder ? "" : (skipped ?? "");
  const ordered = [
    ...people.filter((item) => item.id === first),
    ...people.filter((item) => item.id !== first && item.id !== last),
    ...people.filter((item) => item.id === last),
  ];

  const pick = (next: CounterpartyShare | null, basis: ShareBasis) =>
    onChange(
      multiple && basis !== "fixed"
        ? next
        : keepShare(saved, next, partner?.id),
      basis,
    );
  // A share for a row's person, adding them first when they're new.
  const apply = (row: SearchListRow, cents: number, basis: ShareBasis) => {
    let accountId: string;
    if (row.kind === "create") {
      const added = addPerson(row.name);
      if (added.failure !== undefined) return added.failure;
      accountId = added.accountId;
    } else accountId = row.option.value;
    return pick({ accountId, amount: cents }, basis);
  };
  const nameOf = (row: SearchListRow) =>
    row.kind === "create" ? row.name : row.option.label;
  const holds = (row: SearchListRow) =>
    row.kind === "option" && row.option.value === holder;

  if (confirmation)
    return <PopoverSteps step="confirmation">{confirmation}</PopoverSteps>;
  return (
    // The keys typed here stay out of the register around the popover.
    <div
      className={styles.sharePicker}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <SearchListChoices
        label="Who is this for"
        placeholder={
          people.length === 0 ? "Their name or company" : "Find or add a person"
        }
        empty="Type a name to share with someone"
        maxLength={PERSON_NAME_MAX}
        createNoun="person"
        options={ordered.map((item) => ({ value: item.id, label: item.name }))}
        choices={CHOICES}
        choice={(row, value) => {
          const basis = value as ShareBasis;
          if (basis !== "fixed" && !sized) return null;
          if (
            basis === "half" &&
            ((!multiple && half === 0) ||
              (row.kind === "option" && row.option.value === skipped))
          )
            return null;
          const pressed = holds(row) && current === basis;
          return {
            name: `Share ${CHOICE_NAME[basis]} with ${nameOf(row)}`,
            pressed,
            // A custom share shows what it stands at.
            label:
              pressed && basis === "fixed" ? money(share!.amount) : undefined,
          };
        }}
        onChoose={(row, value) =>
          apply(row, value === "half" ? half : amount, value as ShareBasis)
        }
        editor={{
          choice: "fixed",
          render: (row) => (
            <CustomShare
              name={nameOf(row)}
              multiple={multiple}
              amount={amount}
              initial={
                holds(row) && current === "fixed"
                  ? share!.amount
                  : half || amount
              }
              onApply={(cents) => apply(row, cents, "fixed")}
            />
          ),
        }}
        // Nothing to clear without a share.
        footer={
          current || clearable
            ? { label: "Not shared", onSelect: () => pick(null, "fixed") }
            : undefined
        }
      />
    </div>
  );
}

// A share typed in a field, in cents, or why it can't be one. A line with
// no amount yet takes the share as its amount, so nothing caps it.
function readShare(text: string, most: number) {
  const reading = readAmount(text);
  if (!reading.ok) return reading;
  if (reading.cents < 0)
    return { ok: false as const, message: "Enter an amount, like 24.50." };
  if (most > 0 && reading.cents > most)
    return {
      ok: false as const,
      message: `A share can be at most ${money(most)}.`,
    };
  return reading;
}

// A person's share as an amount, in their row.
function CustomShare({
  name,
  multiple,
  amount,
  initial,
  onApply,
}: {
  name: string;
  multiple: boolean;
  amount: number;
  initial: number;
  // Returns why the share can't apply.
  onApply: (cents: number) => string | null;
}) {
  const [text, setText] = useState(initial ? (initial / 100).toFixed(2) : "");
  const [error, setError] = useState("");
  return (
    <SearchListChoiceEditor
      label={`${name}’s share${multiple ? " per transaction" : ""}`}
      submitLabel={`Share with ${name}`}
      error={error || undefined}
      onSubmit={() => {
        const reading = readShare(text, amount);
        setError(reading.ok ? (onApply(reading.cents) ?? "") : reading.message);
      }}
    >
      <AmountInput
        value={text}
        onChange={(value) => {
          if (!sameAmount(text, value)) setError("");
          setText(value);
        }}
      />
    </SearchListChoiceEditor>
  );
}
