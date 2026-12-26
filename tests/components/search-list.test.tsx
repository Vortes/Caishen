import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { expect, test } from "vitest";
import { Field } from "~/components/ui/field";
import { Popover } from "~/components/ui/popover";
import {
  SearchList,
  SearchListChoiceEditor,
  SearchListChoices,
  SearchSuggestions,
  type SearchListRow,
} from "~/components/ui/search-list";
import { SurfaceProvider } from "~/components/ui/surface";
import { TextInput } from "~/components/ui/text-input";

const categories = [
  { value: "rta", label: "Ready to Assign", group: "Inflow", amount: 50000 },
  { value: "rent", label: "Rent", group: "Bills", amount: 120000 },
  { value: "power", label: "Electric", group: "Bills", amount: 0 },
  { value: "food", label: "Groceries", group: "Everyday", amount: -2500 },
];

function Category({
  error,
  initial = "",
  ...props
}: Partial<ComponentProps<typeof SearchList>> & {
  error?: string;
  initial?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <SurfaceProvider container={document.body}>
      <Field label="Category" error={error}>
        <SearchList
          value={value}
          onChange={setValue}
          options={categories}
          placeholder="Choose a category"
          {...props}
        />
      </Field>
      <output aria-label="Chosen">{value}</output>
    </SurfaceProvider>
  );
}

test("the field's label names the list and its error describes it", async () => {
  const user = userEvent.setup();
  render(<Category error="Choose where to move it." />);

  const field = screen.getByRole("combobox", { name: "Category" });
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(
    document.getElementById(field.getAttribute("aria-describedby")!)
      ?.textContent,
  ).toBe("Choose where to move it.");

  await user.click(field);
  expect(screen.getByRole("listbox", { name: "Category" })).toBeDefined();
});

test("arriving opens the list with the chosen name selected, so typing replaces it", async () => {
  const user = userEvent.setup();
  render(<Category initial="rent" />);

  await user.tab();

  const field = screen.getByRole("combobox", { name: "Category" });
  expect(field.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("listbox", { name: "Category" })).toBeDefined();
  const input = field as HTMLInputElement;
  expect(input.value.slice(input.selectionStart!, input.selectionEnd!)).toBe(
    "Rent",
  );
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "Rent",
  );
});

test("focus a click lands elsewhere, on the label or a button that opens the form, leaves the list closed", async () => {
  const user = userEvent.setup();
  render(<Category initial="rent" />);
  const field = screen.getByRole("combobox", { name: "Category" });

  await user.click(screen.getByText("Category", { selector: "label" }));
  expect(field.getAttribute("aria-expanded")).toBe("false");

  await user.click(document.body);
  field.focus();
  expect(field.getAttribute("aria-expanded")).toBe("false");

  await user.click(field);
  expect(field.getAttribute("aria-expanded")).toBe("true");
});

test("typing filters the options by their label and their group", async () => {
  const user = userEvent.setup();
  render(<Category />);

  await user.click(screen.getByRole("combobox", { name: "Category" }));
  await user.keyboard("ren");
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["Rent$1,200.00"]);

  await user.clear(screen.getByRole("combobox", { name: "Category" }));
  await user.keyboard("bills");
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["Rent$1,200.00", "Electric$0.00"]);
});

test("the arrow keys move from the chosen option, and Enter picks and closes the list", async () => {
  const user = userEvent.setup();
  render(<Category initial="rent" />);

  const field = screen.getByRole("combobox", { name: "Category" });
  await user.click(field);
  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
  expect(field.getAttribute("aria-activedescendant")).toBe(
    screen.getByRole("option", { name: /Electric/ }).id,
  );
  await user.keyboard("{ArrowDown}{Enter}");

  expect(screen.getByRole("status", { name: "Chosen" }).textContent).toBe(
    "food",
  );
  expect(field.getAttribute("aria-expanded")).toBe("false");
  expect((field as HTMLInputElement).value).toBe("Groceries");
});

test("Tab takes the highlighted match once something is typed, and takes nothing before", async () => {
  const user = userEvent.setup();
  render(
    <>
      <Category />
      <button type="button">Next</button>
    </>,
  );
  const chosen = screen.getByRole("status", { name: "Chosen" });

  await user.tab();
  await user.tab();
  expect(chosen.textContent).toBe("");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Next" }),
  );

  await user.tab({ shift: true });
  await user.keyboard("ren");
  await user.tab();
  expect(chosen.textContent).toBe("rent");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Next" }),
  );
});

test("Escape closes only the list, and the popover around it stays open", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={document.body}>
      <Popover label="Move money" trigger={<button>Move</button>}>
        <Field label="To">
          <SearchList
            value=""
            onChange={() => undefined}
            options={categories}
          />
        </Field>
      </Popover>
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Move" }));
  const field = screen.getByRole("combobox", { name: "To" });
  await user.click(field);
  await user.keyboard("{Escape}");

  expect(field.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("dialog", { name: "Move money" })).toBeDefined();

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Move money" })).toBeNull();
});

test("the New row carries the typed name, and Enter takes it once nothing else matches", async () => {
  const user = userEvent.setup();
  const created: string[] = [];
  render(
    <Category
      onCreate={{ noun: "category", create: (name) => created.push(name) }}
    />,
  );

  await user.click(screen.getByRole("combobox", { name: "Category" }));
  expect(screen.getByRole("option", { name: "New category" })).toBeDefined();

  await user.keyboard("Gifts");
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["New category “Gifts”"]);
  await user.keyboard("{Enter}");

  expect(created).toEqual(["Gifts"]);
  expect(screen.getByRole("status", { name: "Chosen" }).textContent).toBe("");
});

test("maxLength stops a new name where it would be refused", async () => {
  const user = userEvent.setup();
  const created: string[] = [];
  render(
    <Category
      maxLength={12}
      onCreate={{ noun: "category", create: (name) => created.push(name) }}
    />,
  );

  await user.click(screen.getByRole("combobox", { name: "Category" }));
  await user.keyboard("Weekend getaways{Enter}");

  expect(created).toEqual(["Weekend geta"]);
});

test("the action row runs its action and picks nothing", async () => {
  const user = userEvent.setup();
  const actions: string[] = [];
  render(
    <Category
      initial="rent"
      onCreate={{ noun: "category", create: () => undefined }}
      action={{
        label: "Split",
        icon: null,
        onSelect: () => actions.push("split"),
      }}
    />,
  );

  const field = screen.getByRole("combobox", { name: "Category" });
  await user.click(field);
  await user.click(screen.getByRole("option", { name: "Split" }));

  expect(actions).toEqual(["split"]);
  expect(screen.getByRole("status", { name: "Chosen" }).textContent).toBe(
    "rent",
  );
  expect(field.getAttribute("aria-expanded")).toBe("false");
});

test("an option that can't be picked still shows, and neither a click nor the arrows take it", async () => {
  const user = userEvent.setup();
  render(
    <Category
      options={categories.map((option) =>
        option.value === "power" ? { ...option, disabled: true } : option,
      )}
    />,
  );

  await user.click(screen.getByRole("combobox", { name: "Category" }));
  const electric = screen.getByRole("option", { name: /Electric/ });
  expect(electric.getAttribute("aria-disabled")).toBe("true");
  await user.click(electric);
  expect(screen.getByRole("status", { name: "Chosen" }).textContent).toBe("");

  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(screen.getByRole("status", { name: "Chosen" }).textContent).toBe(
    "food",
  );
});

test("each group's name heads its options, once", async () => {
  const user = userEvent.setup();
  render(<Category />);

  await user.click(screen.getByRole("combobox", { name: "Category" }));

  const list = screen.getByRole("listbox", { name: "Category" });
  expect(
    within(list)
      .getAllByText(/^(Inflow|Bills|Everyday)$/)
      .map((heading) => heading.textContent),
  ).toEqual(["Inflow", "Bills", "Everyday"]);
});

test("a click picks and moves on, and the closed field shows the label alone", async () => {
  const user = userEvent.setup();
  const picked: string[] = [];
  render(<Category onPicked={(value) => picked.push(value)} />);

  const field = screen.getByRole("combobox", { name: "Category" });
  await user.click(field);
  await user.click(screen.getByRole("option", { name: /Rent/ }));

  expect(picked).toEqual(["rent"]);
  expect(field.getAttribute("aria-expanded")).toBe("false");
  expect((field as HTMLInputElement).value).toBe("Rent");
  expect(field.parentElement!.textContent).not.toContain("$");
});

// Suggestions mode: free text, with earlier names offered under it.

function Payee({ onSubmit }: { onSubmit?: (payee: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <SurfaceProvider container={document.body}>
      <form
        aria-label="Purchase"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit?.(value);
        }}
      >
        <Field label="Payee">
          <SearchSuggestions
            value={value}
            onChange={setValue}
            suggestions={["Trader Joe’s", "Target", "Corner Deli"]}
          />
        </Field>
      </form>
      <output aria-label="Typed">{value}</output>
    </SurfaceProvider>
  );
}

test("any text typed reaches onChange, matching a suggestion or not", async () => {
  const user = userEvent.setup();
  render(<Payee />);

  await user.type(screen.getByRole("combobox", { name: "Payee" }), "Tar");
  expect(screen.getByRole("status", { name: "Typed" }).textContent).toBe("Tar");
  await user.keyboard("dis");
  expect(screen.getByRole("status", { name: "Typed" }).textContent).toBe(
    "Tardis",
  );
});

test("a suggestion is taken with the arrow keys and Enter, or with a click", async () => {
  const user = userEvent.setup();
  const submitted: string[] = [];
  render(<Payee onSubmit={(payee) => submitted.push(payee)} />);
  const field = screen.getByRole("combobox", { name: "Payee" });
  const typed = screen.getByRole("status", { name: "Typed" });

  await user.click(field);
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["Trader Joe’s", "Target", "Corner Deli"]);
  await user.keyboard("ta{ArrowDown}{ArrowDown}{Enter}");
  expect(typed.textContent).toBe("Target");
  expect(field.getAttribute("aria-expanded")).toBe("false");
  expect(submitted).toEqual([]);

  await user.clear(field);
  await user.keyboard("deli");
  await user.click(screen.getByRole("option", { name: "Corner Deli" }));
  expect(typed.textContent).toBe("Corner Deli");
  expect(field.getAttribute("aria-expanded")).toBe("false");
});

test("Enter on typed text sends the surrounding form, even with suggestions showing", async () => {
  const user = userEvent.setup();
  const submitted: string[] = [];
  render(<Payee onSubmit={(payee) => submitted.push(payee)} />);

  await user.type(screen.getByRole("combobox", { name: "Payee" }), "Tar");
  expect(screen.getByRole("option", { name: "Target" })).toBeDefined();
  await user.keyboard("{Enter}");

  expect(submitted).toEqual(["Tar"]);
});

const people = [
  { value: "mei", label: "Mei Chen" },
  { value: "mom", label: "Mom" },
  { value: "momd", label: "Momd" },
  { value: "sam", label: "Sam" },
];

const rowName = (row: SearchListRow) =>
  row.kind === "option" ? row.option.label : row.name;

// A share picker in miniature: who down the side, how much across. Mom has
// All, and nobody is offered Half twice: Mei's row leaves it out.
function Picker({
  picked = [],
  refuse,
  ...rest
}: Partial<ComponentProps<typeof SearchListChoices>> & {
  picked?: string[];
  refuse?: string;
}) {
  return (
    <SurfaceProvider container={document.body}>
      <Popover
        label="Who this is for"
        trigger={<button>Share</button>}
        size="form"
        autoFocus={false}
      >
        <SearchListChoices
          label="Who is this for"
          options={people}
          createNoun="person"
          placeholder="Find or add a person"
          maxLength={120}
          empty="Type a name to share with someone"
          choices={[
            { value: "half", label: "Half" },
            { value: "full", label: "All" },
            { value: "fixed", label: "Custom" },
          ]}
          choice={(row, value) =>
            value === "half" && rowName(row) === "Mei Chen"
              ? null
              : {
                  name: `${value} with ${rowName(row)}`,
                  pressed: value === "full" && rowName(row) === "Mom",
                }
          }
          onChoose={(row, value) => {
            picked.push(`${value} ${rowName(row)}`);
            return refuse ?? null;
          }}
          editor={{
            choice: "fixed",
            render: (row) => <Amount name={rowName(row)} picked={picked} />,
          }}
          footer={{
            label: "Not shared",
            onSelect: () => {
              picked.push("none");
              return null;
            },
          }}
          {...rest}
        />
      </Popover>
    </SurfaceProvider>
  );
}

function Amount({ name, picked }: { name: string; picked: string[] }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  return (
    <SearchListChoiceEditor
      label={`${name}’s share`}
      submitLabel={`Share with ${name}`}
      error={error}
      onSubmit={() => {
        if (!text) return setError("Enter an amount, like 24.50.");
        picked.push(`${text} ${name}`);
      }}
    >
      <TextInput value={text} onChange={setText} />
    </SearchListChoiceEditor>
  );
}

async function openPicker(props: Parameters<typeof Picker>[0] = {}) {
  const user = userEvent.setup();
  render(<Picker {...props} />);
  await user.click(screen.getByRole("button", { name: "Share" }));
  const search = screen.getByRole("combobox", { name: "Who is this for" });
  return { user, search };
}

// The choice the highlight is on, by its accessible name.
const highlighted = (search: HTMLElement) =>
  document
    .getElementById(search.getAttribute("aria-activedescendant") ?? "")
    ?.getAttribute("aria-label");
const rowNames = () =>
  screen.getAllByRole("rowheader").map((header) => header.textContent);
const choicesOf = (person: string) =>
  within(screen.getByRole("row", { name: new RegExp(`^${person}`) }))
    .getAllByRole("button")
    .map((button) => button.textContent);

test("the search opens focused and empty over the always-open list, with the first row's first choice highlighted", async () => {
  const { search } = await openPicker();

  expect(document.activeElement).toBe(search);
  expect(search).toHaveProperty("value", "");
  expect(search.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("grid", { name: "Who is this for" })).toBeDefined();
  expect(rowNames()).toEqual(["Mei Chen", "Mom", "Momd", "Sam"]);
  // Mei's row leaves Half out, so her first choice is All.
  expect(choicesOf("Mei Chen")).toEqual(["All", "Custom"]);
  expect(highlighted(search)).toBe("full with Mei Chen");
  // The choice a row already has is marked.
  expect(
    screen
      .getByRole("button", { name: "full with Mom" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});

test("the arrow keys move the highlight down the rows and across the choices, and Enter takes it", async () => {
  const picked: string[] = [];
  const { user, search } = await openPicker({ picked });

  await user.keyboard("{ArrowDown}");
  expect(highlighted(search)).toBe("full with Mom");
  await user.keyboard("{ArrowLeft}");
  expect(highlighted(search)).toBe("half with Mom");
  await user.keyboard("{ArrowLeft}");
  expect(highlighted(search)).toBe("half with Mom");
  await user.keyboard("{ArrowDown}");
  expect(highlighted(search)).toBe("half with Momd");
  await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
  // The top holds, and a row without Half falls to its first choice.
  expect(highlighted(search)).toBe("full with Mei Chen");
  // From there the highlight keeps the choice it last showed.
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");

  expect(picked).toEqual(["full Momd"]);
  expect(document.activeElement).toBe(search);
});

test("ArrowRight moves across the choices only with the caret at the end of the search", async () => {
  const { user, search } = await openPicker();

  await user.type(search, "Mom");
  expect(highlighted(search)).toBe("full with Mom");
  await user.keyboard("{ArrowRight}");
  expect(highlighted(search)).toBe("fixed with Mom");
  await user.keyboard("{ArrowLeft}{Home}{ArrowRight}");
  expect(highlighted(search)).toBe("full with Mom");
});

test("typing filters the rows, and a name nobody has is a New row that takes choices too", async () => {
  const picked: string[] = [];
  const { user, search } = await openPicker({ picked });

  await user.type(search, "mom");
  expect(rowNames()).toEqual(["Mom", "Momd"]);
  await user.type(search, "x");
  expect(rowNames()).toEqual(["New person “momx”"]);
  expect(highlighted(search)).toBe("half with momx");
  await user.keyboard("{Enter}");

  expect(picked).toEqual(["half momx"]);
});

test("a click on a choice takes it, and the footer undoes them", async () => {
  const picked: string[] = [];
  const { user } = await openPicker({ picked });

  await user.click(screen.getByRole("button", { name: "half with Sam" }));
  await user.click(screen.getByRole("button", { name: "Not shared" }));

  expect(picked).toEqual(["half Sam", "none"]);
});

test("a choice that can't apply says why under its row and stays open", async () => {
  const picked: string[] = [];
  const { user } = await openPicker({
    picked,
    refuse: "Sam can't be shared with.",
  });

  await user.click(screen.getByRole("button", { name: "half with Sam" }));

  expect(
    within(screen.getByRole("row", { name: /^Sam/ })).getByRole("alert")
      .textContent,
  ).toBe("Sam can't be shared with.");
  expect(picked).toEqual(["half Sam"]);
});

test("the editor's choice opens a field in the row, which Enter submits", async () => {
  const picked: string[] = [];
  const { user } = await openPicker({ picked });

  await user.click(screen.getByRole("button", { name: "fixed with Sam" }));
  const field = screen.getByRole("textbox", { name: "Sam’s share" });
  expect(document.activeElement).toBe(field);
  await user.keyboard("{Enter}");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(
    within(screen.getByRole("row", { name: /^Sam/ })).getByText(
      "Enter an amount, like 24.50.",
    ),
  ).toBeDefined();
  await user.type(field, "12{Enter}");

  expect(picked).toEqual(["12 Sam"]);
});

test("Cancel, Escape, or a click on another row closes the editor and keeps the popover open", async () => {
  const picked: string[] = [];
  const { user, search } = await openPicker({ picked });
  const open = () =>
    user.click(screen.getByRole("button", { name: "fixed with Sam" }));
  const editing = () => screen.queryByRole("textbox", { name: "Sam’s share" });

  await open();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(editing()).toBeNull();
  expect(document.activeElement).toBe(search);

  await open();
  await user.keyboard("{Escape}");
  expect(editing()).toBeNull();
  expect(screen.getByRole("dialog", { name: "Who this is for" })).toBeDefined();
  expect(document.activeElement).toBe(search);

  await open();
  await user.click(screen.getByRole("button", { name: "full with Mom" }));
  expect(editing()).toBeNull();
  // The click that closed the editor took nothing.
  expect(picked).toEqual([]);
  expect(highlighted(search)).toBe("full with Mom");
});

test("Escape clears the search first, then closes the popover", async () => {
  const { user, search } = await openPicker();

  await user.type(search, "sa");
  await user.keyboard("{Escape}");
  expect(search).toHaveProperty("value", "");
  expect(screen.getByRole("dialog", { name: "Who this is for" })).toBeDefined();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Who this is for" })).toBeNull();
});

test("an empty list says why, and maxLength stops a typed name where it would be refused", async () => {
  const { user, search } = await openPicker({ options: [], maxLength: 5 });

  expect(screen.getByText("Type a name to share with someone")).toBeDefined();
  await user.type(search, "Bartholomew");
  expect(search).toHaveProperty("value", "Barth");
  expect(rowNames()).toEqual(["New person “Barth”"]);
});

// A picker whose New row adds the person as a choice is taken, and then
// refuses the choice, by a click or from the editor.
function Adding() {
  const [options, setOptions] = useState(people);
  const refuse = (row: SearchListRow) => {
    if (row.kind === "create")
      setOptions([...options, { value: "new", label: row.name }]);
    return "Save or cancel the open transaction first.";
  };
  return (
    <Picker
      options={options}
      onChoose={refuse}
      editor={{
        choice: "fixed",
        render: (row) => <RefusedAmount row={row} onSubmit={refuse} />,
      }}
    />
  );
}

function RefusedAmount({
  row,
  onSubmit,
}: {
  row: SearchListRow;
  onSubmit: (row: SearchListRow) => string;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  return (
    <SearchListChoiceEditor
      label={`${rowName(row)}’s share`}
      submitLabel={`Share with ${rowName(row)}`}
      error={error}
      onSubmit={() => setError(onSubmit(row))}
    >
      <TextInput value={text} onChange={setText} />
    </SearchListChoiceEditor>
  );
}

test("what a New row was refused with stays with that person once they are in the list", async () => {
  const user = userEvent.setup();
  render(<Adding />);
  await user.click(screen.getByRole("button", { name: "Share" }));
  const search = screen.getByRole("combobox", { name: "Who is this for" });
  await user.keyboard("Priya");
  expect(rowNames()).toEqual(["New person “Priya”"]);

  await user.click(screen.getByRole("button", { name: "full with Priya" }));

  expect(rowNames()).toEqual(["Priya"]);
  expect(
    within(screen.getByRole("row", { name: /^Priya/ })).getByRole("alert")
      .textContent,
  ).toBe("Save or cancel the open transaction first.");
  expect(highlighted(search)).toBe("full with Priya");
});

test("an amount refused on a New row stays open, as typed, on that person's row", async () => {
  const user = userEvent.setup();
  render(<Adding />);
  await user.click(screen.getByRole("button", { name: "Share" }));
  await user.keyboard("Priya");
  await user.click(screen.getByRole("button", { name: "fixed with Priya" }));
  await user.keyboard("12{Enter}");

  expect(rowNames()).toEqual(["Priya"]);
  const row = within(screen.getByRole("row", { name: /^Priya/ }));
  const amount = row.getByLabelText("Priya’s share");
  expect(amount).toHaveProperty("value", "12");
  expect(document.activeElement).toBe(amount);
  expect(
    row.getByText("Save or cancel the open transaction first."),
  ).toBeDefined();
});

test("Enter that confirms composed text takes nothing", async () => {
  const picked: string[] = [];
  const { search } = await openPicker({ picked });

  fireEvent.keyDown(search, { key: "Enter", isComposing: true });

  expect(picked).toEqual([]);
  expect(screen.getByRole("dialog", { name: "Who this is for" })).toBeDefined();
});

test("Shift+Left stays available for text selection without moving across the choices", async () => {
  const { user, search } = await openPicker();
  await user.keyboard("Sam{ArrowRight}");
  expect(highlighted(search)).toBe("full with Sam");

  expect(fireEvent.keyDown(search, { key: "ArrowLeft", shiftKey: true })).toBe(
    true,
  );

  expect(highlighted(search)).toBe("full with Sam");
});

test("with the editor open, a click on the footer only closes it", async () => {
  const picked: string[] = [];
  const { user, search } = await openPicker({ picked });
  await user.click(screen.getByRole("button", { name: "fixed with Sam" }));
  expect(screen.getByLabelText("Sam’s share")).toBeDefined();

  await user.click(screen.getByRole("button", { name: "Not shared" }));

  expect(picked).toEqual([]);
  expect(screen.queryByLabelText("Sam’s share")).toBeNull();
  expect(document.activeElement).toBe(search);
  await user.click(screen.getByRole("button", { name: "Not shared" }));
  expect(picked).toEqual(["none"]);
});

// A finger's tap, as the browser reports its click.
const tap = (target: HTMLElement) =>
  fireEvent(
    target,
    new PointerEvent("click", {
      bubbles: true,
      cancelable: true,
      pointerType: "touch",
    }),
  );

test("a tap on a row that isn't lit only lights it, on its name or on a choice it shows", async () => {
  const picked: string[] = [];
  const { search } = await openPicker({ picked });

  tap(screen.getByRole("rowheader", { name: "Sam" }));
  expect(picked).toEqual([]);
  expect(highlighted(search)).toBe("half with Sam");

  // Mom's All shows on her unlit row, because it is what she has.
  tap(screen.getByRole("button", { name: "full with Mom" }));
  expect(picked).toEqual([]);
  expect(highlighted(search)).toBe("full with Mom");

  tap(screen.getByRole("button", { name: "full with Mom" }));
  expect(picked).toEqual(["full Mom"]);
});

test("what the search highlights is always inside the grid it controls, the footer too", async () => {
  const { user, search } = await openPicker();
  const grid = screen.getByRole("grid", { name: "Who is this for" });
  expect(search.getAttribute("aria-controls")).toBe(grid.id);

  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
  const active = document.getElementById(
    search.getAttribute("aria-activedescendant") ?? "",
  );
  const footer = within(grid).getByRole("row", { name: "Not shared" });
  const cell = within(footer).getByRole("gridcell");
  expect(active).toBe(within(cell).getByRole("button", { name: "Not shared" }));
});

test("with no rows and no footer, the search controls nothing and isn't expanded", async () => {
  const { search } = await openPicker({
    options: [],
    createNoun: undefined,
    footer: undefined,
  });

  expect(screen.queryByRole("grid")).toBeNull();
  expect(search.getAttribute("aria-controls")).toBeNull();
  expect(search.getAttribute("aria-expanded")).toBe("false");
});
