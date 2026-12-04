"use client";

import { CheckIcon, ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { formatMoney } from "~/components/budget/format";
import { Field, FieldError, FormError, useFieldControl } from "./field";
import field from "./field.module.css";
import { IconButton } from "./icon-button";
import { Popover } from "./popover";
import styles from "./search-list.module.css";
import { Tag } from "./tag";

export type SearchListOption = {
  value: string;
  label: string;
  group?: string;
  // A balance shown beside the option in the open list, in cents.
  amount?: number;
  // A short neutral label beside the name, for the one option that stands
  // apart, such as the person also on Caishen.
  tag?: string;
  disabled?: boolean;
};

// One option from a list the person searches by typing, in the field's
// well. Arriving opens the list under the well with the chosen name
// selected, so typing replaces it and filters by group and label. The arrow
// keys move, Enter or a click picks, Tab takes the highlighted match once
// something is typed or chosen, and Escape closes only the list. Focus
// stays in the field. Inside a Field, which names and describes it.
export function SearchList({
  value,
  onChange,
  options,
  placeholder,
  disabled,
  readOnly,
  maxLength,
  inputRef,
  onPicked,
  onCreate,
  action,
  displayValue,
}: {
  value: string;
  onChange: (value: string) => void;
  options: readonly SearchListOption[];
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  // The longest name onCreate can take.
  maxLength?: number;
  inputRef?: Ref<HTMLInputElement>;
  // Moves on to the next field after a click or Enter takes an option.
  onPicked?: (value: string) => void;
  // A New row pinned above the options, like YNAB's New Category. It
  // carries a typed name that matches no option exactly, and Enter takes
  // it once nothing else matches.
  onCreate?: { noun: string; create: (name: string) => void };
  // An action that shares the New row, like Split, so neither costs the
  // options any height.
  action?: { label: string; icon: ReactNode; onSelect: () => void };
  // Shown in the closed field for a value that isn't an option, such as a
  // register entry's Split.
  displayValue?: string;
}) {
  const control = useFieldControl();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  // The field's text while the list is open: the chosen name until typing
  // replaces it, which is when it starts filtering.
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState(false);
  // The option the arrow keys or the pointer moved to; until then, the
  // chosen one, or the first match once something is typed.
  const [active, setActive] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const open = expanded && !disabled && !readOnly;
  const chosen = options.find((option) => option.value === value);
  const search = typed ? query.trim().toLowerCase() : "";
  const visible = options.filter((option) =>
    `${option.group ?? ""} ${option.label}`.toLowerCase().includes(search),
  );
  const named =
    search && !options.some((option) => option.label.toLowerCase() === search);
  const creatable = onCreate
    ? { value: CREATE, label: named ? query.trim() : "" }
    : undefined;
  const acting = action ? { value: ACTION, label: action.label } : undefined;
  const pinned = [creatable, acting].filter((option) => option !== undefined);
  const pickable = [...pinned, ...visible.filter((option) => !option.disabled)];
  const current =
    pickable.find((option) => option.value === active) ??
    (search ? undefined : pickable.find((option) => option.value === value)) ??
    pickable.find((option) => !pinned.includes(option)) ??
    creatable;
  const optionId = (option: SearchListOption) =>
    option === creatable
      ? `${listId}-create`
      : option === acting
        ? `${listId}-action`
        : `${listId}-${visible.indexOf(option)}`;

  const show = (text?: string) => {
    setQuery(text ?? chosen?.label ?? displayValue ?? "");
    setTyped(text !== undefined);
    setActive(null);
    setExpanded(true);
  };
  // A click or Enter moves on to the next field through onPicked; Tab
  // already moves on by itself.
  const pick = (option: SearchListOption, advance = true) => {
    if (option.disabled) return;
    setExpanded(false);
    if (option === creatable) onCreate?.create(option.label);
    else if (option === acting) action?.onSelect();
    else {
      onChange(option.value);
      if (advance) onPicked?.(option.value);
    }
  };
  const step = (by: number) => {
    const index = current ? pickable.indexOf(current) : -1;
    const next =
      pickable[Math.min(pickable.length - 1, Math.max(0, index + by))];
    if (!next) return;
    setActive(next.value);
    listRef.current
      ?.querySelector(`[id="${optionId(next)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) show();
      else step(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      if (current) pick(current);
    } else if (event.key === "Escape" && open) {
      // Only the list closes; the editor or popover around it stays open.
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
    } else if (
      event.key === "Tab" &&
      open &&
      (search.length > 0 || chosen !== undefined) &&
      current &&
      !pinned.includes(current)
    ) {
      pick(current, false);
    }
  };
  return (
    <Popover
      label={control.label}
      size="trigger"
      open={open}
      onOpenChange={(next) => {
        if (!next) setExpanded(false);
      }}
      anchor={
        <div
          className={`${field.well} ${styles.well}`}
          data-well=""
          data-invalid={control.invalid ? "" : undefined}
          data-disabled={disabled ? "" : undefined}
          onMouseDown={keepFocus}
          onClick={(event) =>
            fromWell(event, () => {
              if (open) setExpanded(false);
              else show();
            })
          }
        >
          <input
            ref={inputRef}
            id={control.id}
            role="combobox"
            className={`${field.input} ${styles.input}`}
            autoComplete="off"
            spellCheck={false}
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={
              open && current ? optionId(current) : undefined
            }
            aria-invalid={control.invalid ? true : undefined}
            aria-describedby={control.describedBy}
            data-holds-escape={open ? "" : undefined}
            disabled={disabled}
            readOnly={readOnly}
            maxLength={maxLength}
            placeholder={placeholder}
            value={open ? query : (chosen?.label ?? displayValue ?? "")}
            onChange={(event) => show(event.target.value)}
            onFocus={(event) => {
              if (!open && arrivedByKeyboard()) show();
              event.currentTarget.select();
            }}
            onBlur={() => setExpanded(false)}
            onKeyDown={onKeyDown}
          />
          <ChevronDownIcon size={14} className={styles.chevron} aria-hidden />
        </div>
      }
    >
      <div
        id={listId}
        role="listbox"
        aria-label={control.label}
        className={styles.list}
        // Keeps focus in the field while the pointer picks.
        onMouseDown={(event) => event.preventDefault()}
      >
        {pinned.length > 0 && (
          <>
            <div className={styles.pinned}>
              {creatable && onCreate && (
                <Row
                  id={optionId(creatable)}
                  icon={<PlusIcon size={13} strokeWidth={2.5} />}
                  label={`New ${onCreate.noun}${creatable.label && ` “${creatable.label}”`}`}
                  pinned
                  active={creatable === current}
                  onActivate={() => setActive(CREATE)}
                  onPick={() => pick(creatable)}
                />
              )}
              {acting && action && (
                <Row
                  id={optionId(acting)}
                  icon={action.icon}
                  label={action.label}
                  pinned
                  active={acting === current}
                  compact={creatable !== undefined}
                  onActivate={() => setActive(ACTION)}
                  onPick={() => pick(acting)}
                />
              )}
            </div>
            {(visible.length > 0 || !creatable?.label) && (
              <hr className={styles.divider} aria-hidden />
            )}
          </>
        )}
        <div ref={listRef} className={styles.scroll}>
          {/* The New row already offers what was typed. */}
          {visible.length === 0 && !creatable?.label && (
            <p className={styles.empty}>No matches for “{query.trim()}”</p>
          )}
          {visible.map((option, index) => [
            option.group && option.group !== visible[index - 1]?.group && (
              <p
                key={`group-${option.group}`}
                className={styles.group}
                aria-hidden
              >
                {option.group}
              </p>
            ),
            <Row
              key={option.value}
              id={optionId(option)}
              icon={
                option.value === value && (
                  <CheckIcon size={13} strokeWidth={2.5} />
                )
              }
              label={option.label}
              selected={option.value === value}
              disabled={option.disabled}
              amount={option.amount}
              tag={option.tag}
              active={option === current}
              onActivate={() => setActive(option.value)}
              onPick={() => pick(option)}
            />,
          ])}
        </div>
      </div>
    </Popover>
  );
}

// Whether the keyboard, not a pointer, was used last. Arriving by Tab opens
// the list; focus a click put there (on the label, or on a button that
// opened the form) leaves it closed until the well itself is clicked.
let pointerLast = false;
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", () => (pointerLast = true), true);
  document.addEventListener("keydown", () => (pointerLast = false), true);
}
const arrivedByKeyboard = () => !pointerLast;

// A click anywhere in the well, the input or the chevron, opens the list
// or closes it, and focuses the input. A press around the input keeps focus
// where it is until then. The toggle is on click because iOS Safari sends
// mouse events only to elements React marks as clickable, which takes an
// onClick.
function keepFocus(event: MouseEvent<HTMLDivElement>) {
  if (event.target !== event.currentTarget.querySelector("input"))
    event.preventDefault();
}
function fromWell(event: MouseEvent<HTMLDivElement>, toggle: () => void) {
  const input = event.currentTarget.querySelector("input");
  if (!input || input.disabled || input.readOnly) return;
  input.focus();
  toggle();
}

function tone(cents: number) {
  return cents < 0 ? "negative" : cents > 0 ? "positive" : "zero";
}

// Stand for the New row and the action beside it, never for options.
const CREATE = "\u0000create";
const ACTION = "\u0000action";
// Keeps a suggestion's key apart from a destination's value.
const SUGGESTION = "\u0000suggestion:";

function Row({
  id,
  icon,
  label,
  selected = false,
  disabled,
  amount,
  tag,
  active,
  pinned,
  compact,
  onActivate,
  onPick,
}: {
  id: string;
  // Absent for a suggestion, whose label lines up with the typed text
  // instead of a check column.
  icon?: ReactNode;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  amount?: number;
  tag?: string;
  active: boolean;
  // New or the action, above the options.
  pinned?: boolean;
  // Sized to its label, so the row beside it keeps the room.
  compact?: boolean;
  onActivate: (event: MouseEvent) => void;
  onPick: () => void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled ? true : undefined}
      data-active={active || undefined}
      data-pinned={pinned ? true : undefined}
      data-compact={compact ? true : undefined}
      className={styles.option}
      onMouseMove={disabled ? undefined : onActivate}
      onClick={disabled ? undefined : onPick}
    >
      <span className={styles.icon} aria-hidden>
        {icon}
      </span>
      <span className={styles.label}>{label}</span>
      {tag && (
        <span className={styles.tag}>
          <Tag>{tag}</Tag>
        </span>
      )}
      {amount !== undefined && (
        <span className={styles.amount} data-tone={tone(amount)}>
          {formatMoney(amount)}
        </span>
      )}
    </div>
  );
}

type ChoiceOption = Pick<SearchListOption, "value" | "label">;

// A row of a SearchListChoices: an option, or the New row with the name
// typed for it.
export type SearchListRow =
  { kind: "option"; option: ChoiceOption } | { kind: "create"; name: string };

// One of the choices each row can offer: its value, and the word it shows.
export type SearchListChoice = { value: string; label: string };

// Stands for the footer among the rows the arrow keys walk.
const FOOTER = "\u0000footer";

const normalize = (text: string) => text.trim().replace(/\s+/g, " ");
const sameName = (a: string, b: string) =>
  normalize(a).toLowerCase() === normalize(b).toLowerCase();

// Whether a click came from a finger.
const tapped = (event: MouseEvent) =>
  (event.nativeEvent as PointerEvent).pointerType === "touch";

// What a search shows: the options holding the typed text, and whether the
// New row is due.
function narrowed(
  options: readonly ChoiceOption[],
  query: string,
  createNoun: string | undefined,
) {
  const search = normalize(query).toLowerCase();
  const visible = search
    ? options.filter((option) => option.label.toLowerCase().includes(search))
    : options;
  const creatable =
    createNoun !== undefined &&
    search !== "" &&
    !options.some((option) => sameName(option.label, search));
  return { visible, creatable };
}

// Its height at open is the least it keeps, so a search that narrows the
// list doesn't pull the edge up under the pointer (rows.md, Nothing moves).
function lockHeight(element: HTMLDivElement | null) {
  if (element && !element.style.minHeight)
    element.style.minHeight = `${element.offsetHeight}px`;
}

// An error that arrives under the last row in view is scrolled to, so it is
// never said out of sight.
function reveal(element: HTMLElement | null) {
  element?.scrollIntoView({ block: "nearest" });
}

// The choice under the pointer on a row. Each choice owns its part of the
// row's width at any height, out to halfway to the next one, so the gaps
// between them and the strips above and below belong to a choice too. Left
// of them all, over the name, there is none.
function choiceAt(row: HTMLElement, x: number) {
  let found: string | undefined;
  let edge = -Infinity;
  for (const cell of row.querySelectorAll<HTMLElement>("[data-choice]")) {
    const button = cell.firstElementChild;
    if (!button) continue;
    const box = button.getBoundingClientRect();
    if (x < (found === undefined ? box.left : (edge + box.left) / 2)) break;
    found = cell.dataset.choice;
    edge = box.right;
  }
  return found;
}

// A row's open editor: whether it opened from the keyboard, which is
// instant as every keyboard opening is (surfaces.md, Motion), and how it
// closes; true sends focus back to the search.
const EditorContext = createContext<{
  instant: boolean;
  close: (refocus: boolean) => void;
} | null>(null);

// A search over a list that is always open, where each row carries the same
// few choices: who down the side, what for them across. The choices show
// only on the row under the highlight, so the words appear once; a choice a
// row already has stays marked. One highlight follows the pointer and the
// arrow keys, up and down the rows and across the choices, and a click or
// Enter takes it. One choice can open an editor (SearchListChoiceEditor) in
// place of the row's choices. Focus stays in the search. Escape clears the
// search, then closes the popover around it. It stands alone in a popover
// that passes autoFocus={false}, not in a Field: label names the search and
// the list.
export function SearchListChoices({
  label,
  options,
  choices,
  choice,
  onChoose,
  editor,
  footer,
  createNoun,
  placeholder,
  maxLength,
  empty,
}: {
  label: string;
  options: readonly ChoiceOption[];
  // The choices, in the order they sit across every row.
  choices: readonly SearchListChoice[];
  // One choice as a row offers it, or null where the row doesn't: the name
  // screen readers give it, whether the row has it now (pressed), and what
  // it shows in place of the choice's word, such as the amount it stands at.
  choice: (
    row: SearchListRow,
    value: string,
  ) => { name: string; pressed?: boolean; label?: string } | null;
  // Takes a choice for a row. Returns why it can't apply, which shows under
  // the row.
  onChoose: (row: SearchListRow, value: string) => string | null;
  // The choice that opens a field in the row instead of applying, and that
  // field: a SearchListChoiceEditor.
  editor?: { choice: string; render: (row: SearchListRow) => ReactNode };
  // A row under the list that undoes the choices, such as "Not shared".
  footer?: { label: string; onSelect: () => string | null };
  // Offers a New row for a typed name that matches no option. Nothing is
  // made until onChoose says so.
  createNoun?: string;
  placeholder?: string;
  maxLength?: number;
  // What the list says when there are no options and nothing is typed.
  empty?: string;
}) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<{ key: string; choice: string } | null>(
    null,
  );
  // The row whose choices are its editor for now.
  const [editing, setEditing] = useState<{
    key: string;
    instant: boolean;
  } | null>(null);
  const [refusal, setRefusal] = useState<{
    key: string;
    message: string;
  } | null>(null);
  // The name on the New row a choice was last taken on.
  const [acted, setActed] = useState<string | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Focus starts in the search. On a phone its keyboard would cover the
  // list, so the list takes focus and the search waits for a tap.
  useEffect(() => {
    const coarse = window.matchMedia?.("(pointer: coarse)").matches;
    (coarse ? frame : input).current?.focus();
  }, []);

  const { visible, creatable } = narrowed(options, query, createNoun);
  const rows: { key: string; row: SearchListRow }[] = [
    ...visible.map((option) => ({
      key: option.value,
      row: { kind: "option" as const, option },
    })),
    ...(creatable
      ? [
          {
            key: CREATE,
            row: { kind: "create" as const, name: normalize(query) },
          },
        ]
      : []),
  ];
  const entries = rows.map((entry) => ({
    ...entry,
    cells: choices.flatMap((item, index) => {
      const cell = choice(entry.row, item.value);
      return cell
        ? [
            {
              value: item.value,
              label: cell.label ?? item.label,
              name: cell.name,
              pressed: cell.pressed ?? false,
              column: index + 2,
            },
          ]
        : [];
    }),
  }));
  type Entry = (typeof entries)[number];

  // Taking a choice on the New row can add that option before the choice is
  // refused. The option's row is then the row that was acted on: what was
  // highlighted, opened or said on the New row stays with it.
  const heir =
    acted !== null && !creatable
      ? visible.find((option) => sameName(option.label, acted))?.value
      : undefined;
  const here = (key: string) =>
    key === CREATE && heir !== undefined ? heir : key;

  // The highlight: where it was put, or else the first row, on the choice it
  // has or its first.
  const keys = [
    ...entries.map((entry) => entry.key),
    ...(footer ? [FOOTER] : []),
  ];
  const at =
    active && keys.includes(here(active.key))
      ? { key: here(active.key), choice: active.choice }
      : null;
  const currentKey = at?.key ?? keys[0];
  const currentEntry = entries.find((entry) => entry.key === currentKey);
  const currentChoice = (
    currentEntry?.cells.find((cell) =>
      at ? cell.value === at.choice : cell.pressed,
    ) ?? currentEntry?.cells[0]
  )?.value;
  const editingEntry =
    editing && entries.find((entry) => entry.key === here(editing.key));
  const refused = refusal && here(refusal.key);
  const rowId = (key: string) => `${listId}-${keys.indexOf(key)}`;
  const choiceId = (key: string, value: string) => `${rowId(key)}-${value}`;

  const take = (entry: Entry, value: string, keyboard = false) => {
    setRefusal(null);
    setActive({ key: entry.key, choice: value });
    if (entry.row.kind === "create") setActed(entry.row.name);
    if (value === editor?.choice)
      return setEditing({ key: entry.key, instant: keyboard });
    const message = onChoose(entry.row, value);
    if (message) setRefusal({ key: entry.key, message });
  };
  const close = (refocus: boolean) => {
    setEditing(null);
    if (refocus) input.current?.focus();
  };
  // A click elsewhere in the list while an editor is open only closes it,
  // and leaves the highlight where the click was.
  const leave = (entry: Entry, value: string) => {
    setActive({ key: entry.key, choice: value });
    close(true);
  };

  // Not shared, or whatever the footer undoes. With an editor open, the
  // click only closes it, like a click on any other row.
  const undo = () => {
    if (!footer) return;
    if (editingEntry) {
      setActive({ key: FOOTER, choice: "" });
      return close(true);
    }
    const message = footer.onSelect();
    setRefusal(message ? { key: FOOTER, message } : null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Keys that pick or confirm text being composed belong to the input
    // method.
    if (event.nativeEvent.isComposing) return;
    const element = event.currentTarget;
    const cells = currentEntry?.cells ?? [];
    const column = cells.findIndex((cell) => cell.value === currentChoice);
    // With a modifier, an arrow selects or moves through the text.
    const plain = !(
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    );
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = currentKey === undefined ? -1 : keys.indexOf(currentKey);
      const next =
        keys[
          Math.min(
            keys.length - 1,
            Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)),
          )
        ];
      if (next === undefined) return;
      // The same choice on the next row, where that row offers it.
      setActive({ key: next, choice: currentChoice ?? "" });
      document
        .getElementById(rowId(next))
        ?.scrollIntoView({ block: "nearest" });
    } else if (
      event.key === "ArrowRight" &&
      plain &&
      element.selectionStart === element.value.length &&
      element.selectionEnd === element.value.length &&
      currentEntry &&
      cells[column + 1]
    ) {
      event.preventDefault();
      setActive({ key: currentEntry.key, choice: cells[column + 1]!.value });
    } else if (
      event.key === "ArrowLeft" &&
      plain &&
      currentEntry &&
      column > 0
    ) {
      event.preventDefault();
      setActive({ key: currentEntry.key, choice: cells[column - 1]!.value });
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (currentKey === FOOTER) undo();
      else if (currentEntry && currentChoice !== undefined)
        take(currentEntry, currentChoice, true);
    } else if (event.key === "Escape" && query) {
      // data-holds-escape keeps the popover open for this one.
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setActive(null);
      setActed(null);
    }
  };
  // The grid is the rows and the footer under them, so whatever the search
  // highlights is inside what it controls. With neither there is no grid.
  const listed = keys.length > 0;

  return (
    <div ref={frame} tabIndex={-1} className={styles.choicesFrame}>
      <div className={styles.choicesSearch}>
        <div className={field.well} data-well="">
          <input
            ref={input}
            role="combobox"
            aria-label={label}
            // The list is always showing, while there is anything in it.
            aria-expanded={listed}
            aria-controls={listed ? listId : undefined}
            aria-haspopup="grid"
            aria-autocomplete="list"
            aria-activedescendant={
              editingEntry || currentKey === undefined
                ? undefined
                : currentEntry && currentChoice !== undefined
                  ? choiceId(currentKey, currentChoice)
                  : rowId(currentKey)
            }
            data-holds-escape={query ? "" : undefined}
            className={`${field.input} ${styles.input}`}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore=""
            maxLength={maxLength}
            placeholder={placeholder}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(null);
              setEditing(null);
              setRefusal(null);
              setActed(null);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
      <div
        id={listed ? listId : undefined}
        role={listed ? "grid" : undefined}
        aria-label={listed ? label : undefined}
        className={styles.choicesList}
      >
        <div ref={lockHeight} className={styles.choicesBody}>
          {entries.length === 0 ? (
            <p className={styles.empty}>
              {normalize(query)
                ? `No matches for “${normalize(query)}”`
                : empty}
            </p>
          ) : (
            <div
              role="rowgroup"
              className={styles.choicesGrid}
              style={{ "--choices": choices.length } as CSSProperties}
              // Keeps focus in the search, or in an open editor, while the
              // pointer picks.
              onMouseDown={(event) => {
                if (!(event.target as Element).closest("[data-choice-editor]"))
                  event.preventDefault();
              }}
            >
              {entries.map((entry) => {
                const isEditing = entry === editingEntry;
                const lit = entry.key === currentKey && !editingEntry;
                return (
                  <div
                    // The New row's person keeps its row, and so the editor
                    // open in it.
                    key={entry.key === heir ? CREATE : entry.key}
                    id={rowId(entry.key)}
                    role="row"
                    className={styles.choicesRow}
                    data-active={lit ? "" : undefined}
                    data-editing={isEditing ? "" : undefined}
                    data-instant={
                      isEditing && editing?.instant ? "" : undefined
                    }
                    onPointerMove={(event) => {
                      // A finger that shifts as it taps isn't pointing: the
                      // tap decides.
                      if (editingEntry || event.pointerType === "touch") return;
                      const value =
                        choiceAt(event.currentTarget, event.clientX) ??
                        entry.cells[0]?.value;
                      if (
                        value !== undefined &&
                        (currentKey !== entry.key || currentChoice !== value)
                      )
                        setActive({ key: entry.key, choice: value });
                    }}
                    // A click on the row takes the lit choice, like Enter. A
                    // pointer that finds the row unlit, as after the arrow
                    // keys moved the highlight away, takes what it is over. A
                    // tap lights the row first, since its choices weren't
                    // showing.
                    onClick={(event) => {
                      const first = entry.cells[0]?.value;
                      if (first === undefined || isEditing) return;
                      const under =
                        choiceAt(event.currentTarget, event.clientX) ?? first;
                      if (editingEntry) return leave(entry, under);
                      if (lit && currentChoice !== undefined)
                        take(entry, currentChoice);
                      else if (tapped(event))
                        setActive({ key: entry.key, choice: first });
                      else take(entry, under);
                    }}
                  >
                    <span role="rowheader" className={styles.choicesName}>
                      {entry.row.kind === "create" && (
                        <PlusIcon size={13} strokeWidth={2.5} aria-hidden />
                      )}
                      <span className={styles.label}>
                        {entry.row.kind === "create"
                          ? `New ${createNoun} “${entry.row.name}”`
                          : entry.row.option.label}
                      </span>
                    </span>
                    {entry.cells.map((cell) => (
                      <span
                        key={cell.value}
                        role="gridcell"
                        data-choice={cell.value}
                        style={{ gridColumn: cell.column }}
                      >
                        <button
                          type="button"
                          id={choiceId(entry.key, cell.value)}
                          className={styles.choice}
                          // Focus stays in the search, or the editor.
                          tabIndex={-1}
                          aria-label={cell.name}
                          aria-pressed={cell.pressed}
                          data-active={
                            lit && currentChoice === cell.value ? "" : undefined
                          }
                          disabled={isEditing}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (editingEntry) leave(entry, cell.value);
                            // The choice an unlit row shows is lit by a tap
                            // too, before a tap takes it.
                            else if (!lit && tapped(event))
                              setActive({ key: entry.key, choice: cell.value });
                            else take(entry, cell.value);
                          }}
                        >
                          {cell.pressed && (
                            <CheckIcon
                              size={13}
                              strokeWidth={2.5}
                              aria-hidden
                            />
                          )}
                          {cell.label}
                        </button>
                      </span>
                    ))}
                    {isEditing && editor && (
                      <EditorContext.Provider
                        value={{ instant: editing?.instant ?? false, close }}
                      >
                        {editor.render(entry.row)}
                      </EditorContext.Provider>
                    )}
                    {refusal && refused === entry.key && !isEditing && (
                      <div ref={reveal} className={styles.choiceError}>
                        <FormError>{refusal.message}</FormError>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {footer && (
          <div role="rowgroup" className={styles.choicesFooter}>
            <div role="row">
              <div role="gridcell">
                {refusal?.key === FOOTER && (
                  <div className={styles.choiceError}>
                    <FormError>{refusal.message}</FormError>
                  </div>
                )}
                <button
                  type="button"
                  id={rowId(FOOTER)}
                  className={styles.footerRow}
                  // Focus stays in the search.
                  tabIndex={-1}
                  data-active={
                    currentKey === FOOTER && !editingEntry ? "" : undefined
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerMove={() => {
                    if (currentKey !== FOOTER && !editingEntry)
                      setActive({ key: FOOTER, choice: "" });
                  }}
                  onClick={undo}
                >
                  {footer.label}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// The field a row's choices turn into, such as an amount, where the choices
// were, so the list never leaves. Enter or the check submits it; the X,
// Escape, or a click elsewhere brings the choices back. It takes focus as it
// opens. Only inside a SearchListChoices editor.
export function SearchListChoiceEditor({
  label,
  submitLabel,
  error,
  onSubmit,
  children,
}: {
  // Names the field for screen readers; the row's name is what shows.
  label: string;
  // Names the check, such as "Share with Mom".
  submitLabel: string;
  // Why what was typed can't apply, under the row.
  error?: string;
  onSubmit: () => void;
  // The input, such as an AmountInput.
  children: ReactNode;
}) {
  const editing = useContext(EditorContext);
  if (!editing)
    throw new Error(
      "A SearchListChoiceEditor belongs in a SearchListChoices editor.",
    );
  const { close, instant } = editing;
  const root = useRef<HTMLDivElement>(null);
  const errorId = useId();
  useEffect(() => {
    root.current?.querySelector("input")?.focus();
  }, []);
  return (
    <>
      <div
        ref={root}
        className={styles.choiceEditor}
        data-choice-editor=""
        data-instant={instant ? "" : undefined}
        // Escape here ends the editor, not the popover around it.
        data-holds-escape=""
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }}
        onBlur={(event) => {
          // Another window taking focus isn't leaving the field.
          if (
            document.hasFocus() &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            close(false);
        }}
      >
        <form
          className={styles.choiceForm}
          noValidate
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onSubmit();
          }}
        >
          <div className={styles.choiceField}>
            <Field
              label={label}
              labelHidden
              sharedErrorId={error ? errorId : undefined}
            >
              {children}
            </Field>
          </div>
          {/* The buttons keep focus in the field, so a click on one isn't a
              click elsewhere. */}
          <IconButton
            size="sm"
            type="submit"
            label={submitLabel}
            onMouseDown={(event) => event.preventDefault()}
          >
            <CheckIcon aria-hidden />
          </IconButton>
          <IconButton
            size="sm"
            label="Cancel"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => close(true)}
          >
            <XIcon aria-hidden />
          </IconButton>
        </form>
      </div>
      {error && (
        <div ref={reveal} className={styles.choiceError}>
          <FieldError id={errorId}>{error}</FieldError>
        </div>
      )}
    </>
  );
}

// Free text, with earlier names suggested under the well, such as a
// payee. Whatever is typed reaches onChange. Arriving opens the
// suggestions, most recent first, and typing filters them; destinations,
// such as a register's transfers, come first under their own group. A
// suggestion is taken only with the arrow keys or a click, so Enter on
// typed text still sends the form. Escape closes only the list. Inside a
// Field, which names and describes it.
export function SearchSuggestions({
  value,
  onChange,
  suggestions,
  destinations = [],
  destination,
  onDestination,
  placeholder,
  disabled,
  readOnly,
  maxLength,
  inputRef,
  onPicked,
}: {
  value: string;
  onChange: (value: string) => void;
  // Most recent first; up to eight that match what's typed show.
  suggestions: readonly string[];
  // Options that aren't free text, each with its group, listed before the
  // suggestions. destination is the chosen one's value.
  destinations?: readonly SearchListOption[];
  destination?: string;
  onDestination?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  maxLength?: number;
  inputRef?: Ref<HTMLInputElement>;
  // Moves on to the next field after a suggestion or destination is taken.
  onPicked?: (value: string) => void;
}) {
  const control = useFieldControl();
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  // What's typed since arriving: arriving shows every suggestion.
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const search = query.trim().toLowerCase();
  const shown = destinations.filter((option) =>
    option.label.toLowerCase().includes(search),
  );
  const options: SearchListOption[] = [
    ...shown,
    ...suggestions
      .filter((suggestion) => suggestion.toLowerCase().includes(search))
      .slice(0, 8)
      .map((suggestion) => ({
        value: `${SUGGESTION}${suggestion}`,
        label: suggestion,
        // Headed only beside destinations, by the field's own name.
        group: shown.length > 0 ? control.label : undefined,
      })),
  ];
  const open = expanded && options.length > 0 && !disabled && !readOnly;
  const current = options[active];
  const optionId = (index: number) => `${listId}-${index}`;

  const show = () => {
    setQuery("");
    setActive(-1);
    setExpanded(true);
  };
  const pick = (index: number) => {
    const option = options[index];
    if (!option) return;
    if (index < shown.length) onDestination?.(option.value);
    else onChange(option.label);
    setExpanded(false);
    setActive(-1);
    onPicked?.(option.value);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (options.length === 0) return;
      event.preventDefault();
      setExpanded(true);
      const next = open
        ? Math.min(
            options.length - 1,
            Math.max(0, active + (event.key === "ArrowDown" ? 1 : -1)),
          )
        : 0;
      setActive(next);
      listRef.current
        ?.querySelector(`[id="${optionId(next)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && open && current) {
      // Only a suggestion the arrows moved to; otherwise the form sends.
      event.preventDefault();
      pick(active);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
    }
  };
  return (
    <Popover
      label={`${control.label} suggestions`}
      size="trigger"
      open={open}
      onOpenChange={(next) => {
        if (!next) setExpanded(false);
      }}
      anchor={
        <div
          className={`${field.well} ${styles.well}`}
          data-well=""
          data-invalid={control.invalid ? "" : undefined}
          data-disabled={disabled ? "" : undefined}
          onMouseDown={keepFocus}
          onClick={(event) =>
            fromWell(event, () => {
              if (expanded) setExpanded(false);
              else show();
            })
          }
        >
          <input
            ref={inputRef}
            id={control.id}
            role="combobox"
            className={`${field.input} ${styles.input}`}
            autoComplete="off"
            spellCheck={false}
            maxLength={maxLength}
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={
              open && current ? optionId(active) : undefined
            }
            aria-invalid={control.invalid ? true : undefined}
            aria-describedby={control.describedBy}
            data-holds-escape={open ? "" : undefined}
            disabled={disabled}
            readOnly={readOnly}
            placeholder={placeholder}
            value={value}
            onChange={(event) => {
              onChange(event.target.value);
              setQuery(event.target.value);
              setActive(-1);
              setExpanded(true);
            }}
            onFocus={(event) => {
              if (arrivedByKeyboard()) show();
              event.currentTarget.select();
            }}
            onBlur={() => setExpanded(false)}
            onKeyDown={onKeyDown}
          />
          <ChevronDownIcon size={14} className={styles.chevron} aria-hidden />
        </div>
      }
    >
      <div
        id={listId}
        role="listbox"
        aria-label={`${control.label} suggestions`}
        className={styles.list}
        // Keeps focus in the field while the pointer picks.
        onMouseDown={(event) => event.preventDefault()}
      >
        <div ref={listRef} className={styles.scroll}>
          {options.map((option, index) => [
            option.group && option.group !== options[index - 1]?.group && (
              <p
                key={`group-${option.group}`}
                className={styles.group}
                aria-hidden
              >
                {option.group}
              </p>
            ),
            <Row
              key={option.value}
              id={optionId(index)}
              icon={
                (index < shown.length
                  ? option.value === destination
                  : option.label === value) && (
                  <CheckIcon size={13} strokeWidth={2.5} />
                )
              }
              label={option.label}
              selected={
                index < shown.length
                  ? option.value === destination
                  : option.label === value
              }
              active={index === active}
              onActivate={() => setActive(index)}
              onPick={() => pick(index)}
            />,
          ])}
        </div>
      </div>
    </Popover>
  );
}
