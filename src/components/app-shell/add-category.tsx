"use client";

import { PlusIcon } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { newId } from "~/components/budget/format";
import type { Command } from "~/domain/engine";
import { Button } from "~/components/ui/button";
import { Field, FormError } from "~/components/ui/field";
import { IconButton } from "~/components/ui/icon-button";
import type { Category, ShellData } from "./model";
import { useHoldOpen } from "./use-hold-open";
import { useShellData } from "./shell-data";
import { Popover } from "~/components/ui/popover";
import { SearchList } from "~/components/ui/search-list";
import { TextInput } from "~/components/ui/text-input";
// The move-money popover's form fields.
import styles from "./move-money.module.css";

// What was just added, for the plan to bring into view.
export type Added =
  { type: "group"; name: string } | { type: "category"; id: string };

export type AddCategory = {
  // Sends a plan command (add, move, rename or delete a group or category)
  // with a summary for its confirmation. Returns why it can't be sent right
  // now, or null once it's on its way, then settles with whether it saved.
  send: (
    command: Command,
    summary: string,
    settled?: (saved: boolean) => void,
  ) => string | null;
  // Shows what was added once it's on the plan.
  reveal: (added: Added) => void;
  // Called with a cleanup while a form is open, so the shell can hold its
  // undo shortcut until it closes.
  holdOpen: () => () => void;
};

const AddCategoryContext = createContext<AddCategory | null>(null);

export const AddCategoryProvider = AddCategoryContext.Provider;

export function useAddCategory() {
  const value = useContext(AddCategoryContext);
  if (!value) throw new Error("useAddCategory needs an AddCategoryProvider.");
  return value;
}

// The engine's limit for names.
export const MAX_NAME_LENGTH = 120;

export function groupNameError(
  groups: ShellData["groups"],
  name: string,
  current?: string,
) {
  if (!name) return "Enter a name for the group.";
  const key = name.toLowerCase();
  const taken = groups.find(
    (item) => item.name !== current && item.name.toLowerCase() === key,
  );
  if (taken) return `You already have a group called ${taken.name}.`;
}

export function categoryNameError(
  groups: ShellData["groups"],
  group: string,
  name: string,
  current?: Category,
) {
  if (!name) return "Enter a name for the category.";
  const key = name.toLowerCase();
  const taken = groups
    .find((item) => item.name === group)
    ?.categories.find(
      (item) => item !== current && item.name.toLowerCase() === key,
    );
  if (taken) return `${group} already has ${taken.name}.`;
}

// Only nonempty groups made up entirely of payment or People categories
// exclude categories of the user's own.
export function isSystemGroup(group: {
  categories: { pays?: unknown; pairs?: unknown }[];
}) {
  return (
    group.categories.length > 0 &&
    group.categories.every((item) => item.pays ?? item.pairs)
  );
}

// A one-field form anchored to whatever opened it. Without a group it adds a
// category group, the folder categories sit in; with one, it adds a category
// to that group.
function AddPopover({
  group,
  open,
  onOpenChange,
  align = "center",
  children,
}: {
  group?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  align?: "start" | "center" | "end";
  children: ReactElement;
}) {
  const { holdOpen, reveal } = useAddCategory();
  // Where focus goes once the form closes: what it added, after an add,
  // otherwise back to the button that opened it.
  const added = useRef<Added | null>(null);
  useHoldOpen(open, holdOpen);
  return (
    <Popover
      label={group ? `Add a category to ${group}` : "Add a category group"}
      trigger={children}
      open={open}
      onOpenChange={onOpenChange}
      align={align}
      size="form"
      onCloseAutoFocus={(event) => {
        const next = added.current;
        added.current = null;
        if (!next) return;
        event.preventDefault();
        reveal(next);
      }}
    >
      <NameForm
        group={group}
        onAdded={(next) => {
          added.current = next;
          onOpenChange(false);
        }}
        onCancel={() => onOpenChange(false)}
      />
    </Popover>
  );
}

// A category made from somewhere other than the plan, like a transaction's
// Category field, with the name and group it was given.
export type NewCategory = { id: string; name: string; group: string };

type NameFormProps = {
  group?: string;
  onCancel: () => void;
} & (
  | { chooseGroup?: false; onAdded: (added: Added) => void }
  | {
      chooseGroup: true;
      name: string;
      onAdded: (category: NewCategory) => void;
      onSettled: (category: NewCategory, saved: boolean) => void;
    }
);

function NameForm(props: NameFormProps) {
  const { group, chooseGroup, onCancel } = props;
  const { groups } = useShellData();
  const { send } = useAddCategory();
  const choices = chooseGroup
    ? groups.filter((item) => !isSystemGroup(item))
    : [];
  const [name, setName] = useState(chooseGroup ? props.name : "");
  const [chosen, setChosen] = useState(
    () =>
      choices.find((item) => item.name === group)?.name ??
      choices[0]?.name ??
      "",
  );
  // The new group's name while one is named in place of a choice. With no
  // groups to choose from, the form starts there.
  const [newGroup, setNewGroup] = useState<string | null>(
    chooseGroup && choices.length === 0 ? "" : null,
  );
  const [error, setError] = useState<{
    field: "name" | "group" | "form";
    message: string;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const groupRef = useRef<HTMLInputElement>(null);
  // Focus follows the switch between the group list and a new group's
  // name, but stays on the category's name as the form opens.
  const switching = useRef(false);
  const focusOnSwitch = useCallback((input: HTMLInputElement | null) => {
    if (!input || !switching.current) return;
    switching.current = false;
    input.focus();
  }, []);
  const newGroupRef = useCallback(
    (input: HTMLInputElement | null) => {
      groupRef.current = input;
      focusOnSwitch(input);
    },
    [focusOnSwitch],
  );
  // Where the category goes; empty for a form that adds a group.
  const target = chooseGroup ? (newGroup?.trim() ?? chosen) : (group ?? "");

  const fail = (field: "name" | "group", message: string) => {
    setError({ field, message });
    (field === "group" ? groupRef : inputRef).current?.focus();
  };

  const submit = () => {
    const trimmed = name.trim();
    if (!props.chooseGroup && !group) {
      const problem = groupNameError(groups, trimmed);
      if (problem) return fail("name", problem);
      const blocked = send(
        { type: "group.add", id: newId(), name: trimmed },
        `Added the ${trimmed} group`,
      );
      if (blocked) setError({ field: "form", message: blocked });
      else props.onAdded({ type: "group", name: trimmed });
      return;
    }

    if (newGroup !== null) {
      const problem = groupNameError(groups, target);
      if (problem) return fail("group", problem);
    }
    const problem = categoryNameError(groups, target, trimmed);
    if (problem) return fail("name", problem);
    const category = { id: newId(), name: trimmed, group: target };
    // A group the plan doesn't have yet is made with its first category.
    const blocked = send(
      {
        type: "category.add",
        id: newId(),
        categoryId: category.id,
        name: trimmed,
        group: target,
      },
      newGroup !== null
        ? `Added the ${target} group with ${trimmed}`
        : `Added ${trimmed} to ${target}`,
      props.chooseGroup
        ? (saved) => props.onSettled(category, saved)
        : undefined,
    );
    if (blocked) setError({ field: "form", message: blocked });
    else if (props.chooseGroup) props.onAdded(category);
    else props.onAdded({ type: "category", id: category.id });
  };

  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        // A portal's events still reach the forms around its trigger, like
        // the transaction editor's.
        event.stopPropagation();
        submit();
      }}
    >
      <div className={styles.fieldSlot}>
        <Field
          label={chooseGroup || group ? "Category name" : "Group name"}
          error={error?.field === "name" ? error.message : undefined}
        >
          <TextInput
            inputRef={inputRef}
            maxLength={MAX_NAME_LENGTH}
            placeholder={chooseGroup || group ? "Groceries" : "Bills"}
            value={name}
            onChange={(next) => {
              setName(next);
              setError(null);
            }}
          />
        </Field>
      </div>
      {chooseGroup && (
        <div className={styles.fieldSlot}>
          {newGroup === null ? (
            <Field label="Category group">
              <SearchList
                inputRef={focusOnSwitch}
                value={chosen}
                onChange={(next) => {
                  setChosen(next);
                  setError(null);
                }}
                options={choices.map((item) => ({
                  value: item.name,
                  label: item.name,
                }))}
                onCreate={{
                  noun: "group",
                  create: (typed) => {
                    switching.current = true;
                    setNewGroup(typed);
                    setError(null);
                  },
                }}
              />
            </Field>
          ) : (
            <Field
              label="New group"
              error={error?.field === "group" ? error.message : undefined}
            >
              <TextInput
                inputRef={newGroupRef}
                maxLength={MAX_NAME_LENGTH}
                placeholder="Bills"
                value={newGroup}
                onChange={(next) => {
                  setNewGroup(next);
                  setError(null);
                }}
                clear={
                  choices.length > 0
                    ? {
                        label: "Back to existing groups",
                        onClear: () => {
                          switching.current = true;
                          setNewGroup(null);
                          setError(null);
                        },
                      }
                    : undefined
                }
              />
            </Field>
          )}
        </div>
      )}
      {error?.field === "form" && (
        <div className={styles.formError}>
          <FormError>{error.message}</FormError>
        </div>
      )}
      <div className={styles.footer}>
        <Button size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" type="submit">
          {!(chooseGroup || group)
            ? "Add category group"
            : newGroup !== null
              ? "Add group and category"
              : "Add category"}
        </Button>
      </div>
    </form>
  );
}

// Adds a category from a transaction's Category field, anchored under it,
// with what was typed there as its name. The group starts as the one the
// field's current category is in, so a related category lands beside it.
export function NewCategoryPopover({
  open,
  name,
  group,
  onOpenChange,
  onAdded,
  onSettled,
  onClosed,
  children,
}: {
  open: boolean;
  name: string;
  group?: string;
  onOpenChange: (open: boolean) => void;
  onAdded: (category: NewCategory) => void;
  onSettled: (category: NewCategory, saved: boolean) => void;
  // Takes focus once the form closes, with what it added, if anything.
  onClosed: (category: NewCategory | null) => void;
  children: ReactElement;
}) {
  const added = useRef<NewCategory | null>(null);
  return (
    <Popover
      label="Add a category"
      size="form"
      anchor={children}
      open={open}
      onOpenChange={onOpenChange}
      autoFocus
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onClosed(added.current);
        added.current = null;
      }}
    >
      <div
        onKeyDown={(event) => {
          // Escape closes this, not the editor around the field.
          if (event.key === "Escape") event.stopPropagation();
        }}
      >
        {/* With no group yet, the form starts on naming one. */}
        <NameForm
          chooseGroup
          name={name}
          group={group}
          onAdded={(category) => {
            added.current = category;
            onAdded(category);
            onOpenChange(false);
          }}
          onSettled={onSettled}
          onCancel={() => onOpenChange(false)}
        />
      </div>
    </Popover>
  );
}

// The + beside the plan's Category header, opened by the shell (N) as well as
// by its button.
export function AddGroupButton({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <AddPopover open={open} onOpenChange={onOpenChange} align="start">
      <IconButton size="sm" label="Add category group" shortcut="N">
        <PlusIcon aria-hidden />
      </IconButton>
    </AddPopover>
  );
}

// The empty plan's way in: a category group comes first, and its categories
// go in it.
export function FirstGroupButton() {
  const [open, setOpen] = useState(false);
  return (
    <AddPopover open={open} onOpenChange={setOpen}>
      <Button variant="primary">
        <PlusIcon aria-hidden />
        Add a category group
      </Button>
    </AddPopover>
  );
}

// The + on a group's header, shown while the pointer or focus is on it.
export function AddToGroupButton({ group }: { group: string }) {
  const [open, setOpen] = useState(false);
  return (
    <AddPopover group={group} open={open} onOpenChange={setOpen} align="start">
      <IconButton size="sm" label={`Add a category to ${group}`}>
        <PlusIcon aria-hidden />
      </IconButton>
    </AddPopover>
  );
}
