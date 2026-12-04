# Search lists

`src/components/ui/search-list.tsx`: `SearchList` and `SearchSuggestions`,
two components over one private row, built on the
[`Popover`](popovers.md) module at `size="trigger"` with `anchor`. Both
sit in a [`Field`](fields.md#field) and throw without one. A third,
[`SearchListChoices`](#searchlistchoices), is a list that is always open,
with each row's choices on the row itself. The field's
well is the input, with a chevron, flush in the form like every other
well. The list floats under it and never grows the form. Focus stays in
the input; the arrow keys move a highlight through `aria-activedescendant`.

Two components, not one with a `mode` prop: they take different values
(an option's `value` against free text) and only `SearchList` has the New
and action rows, so one prop list would carry props that do nothing in
the other mode.

```text
What does the person enter?
 ├── One option from a short fixed list, picked without typing (an
 │     account type, a month) → Select (selects.md)
 ├── One option from a list they search by typing (a category, an
 │     account, who paid) → SearchList
 ├── One option from a list they search, where each option has its own
 │     choices to make before anything applies (who a share is for, and
 │     how much) → SearchListChoices
 ├── Free text, with earlier entries offered (a payee, who owes it)
 │     → SearchSuggestions
 └── Free text with nothing to offer (a name, a note) → TextInput
```

## SearchList

`value` (the chosen option's `value`, `""` for none), `onChange(value)`,
`options`, `placeholder`, `disabled`, `readOnly`, `maxLength`, `inputRef`,
`onPicked`, `onCreate`, `action`, `displayValue`. Nothing else exists.

`options` are `{ value, label, group?, amount?, disabled? }`:

- `group`: a heading over each run of options with that group. Sort the
  options by group first; a heading shows wherever the group changes.
- `amount`: a balance in cents beside the option, in the open list only,
  toned positive, negative or zero. The closed field shows the label alone,
  so every list reads the same in a narrow column.
- `disabled`: shown dimmed and never picked, by click, Enter or Tab. Use it
  for an option the person needs to see but can't take, such as a category
  short of the amount to cover. Leave out options that never apply.
- `tag`: a neutral [`Tag`](labels.md#tag) beside the label, for the one
  option that stands apart. Like any tag, it
  marks an exception; if most options would carry one, drop it.

The rows above the options:

- `onCreate: { noun, create(name) }`: a New row pinned at the top
  ("New category “Rent”"). Enter takes it once nothing else matches.
  Only where the person can make the missing option on the spot (the
  register's category, and the group in its add-category form).
- `maxLength`: the longest name the New row can carry, so the well stops
  typing where the server would refuse it.
- `action: { label, icon, onSelect }`: an action that shares the New row,
  such as the register's Split. It is not an option and never shows in
  the closed field.
- `displayValue`: the closed field's text for a value that isn't an option,
  such as "Split". Never a placeholder; that's `placeholder`.

What it does, with nothing for the screen to wire:

- Arriving (focus or a click) opens the list with the chosen name
  selected, so typing replaces it and filters by group and label.
- A click anywhere in the well, on the input or the chevron, opens the
  list or closes it. `SearchSuggestions` does the same.
- ArrowDown and ArrowUp open the list or move the highlight. Enter or a
  click picks and calls `onPicked`, for a form that moves on by itself.
- Tab takes the highlighted match once something is typed or an option is
  chosen, then moves on as Tab does; it never takes the New or action row.
  Before that, Tab only moves on. Typing "ren" and pressing Tab takes Rent.
- Escape closes only the list; the editor or popover around it stays open.
- On a phone the well is 44px with 16px text, so focusing it doesn't zoom
  the page, and rows are 44px (`--size-row-lg`), as in a `Select`.

```tsx
// Correct (move-money.tsx)
<Field label={label} error={error}>
  <SearchList
    value={value ?? ""}
    onChange={onChange}
    options={options.map((option) => ({
      value: option.id,
      label: option.name,
      group: option.group,
      amount: option.available,
      disabled: short(option),
    }))}
    placeholder="Choose a category"
  />
</Field>

// Incorrect: the old hand-built destination. Its own well, list, keys and
// error wiring, a search icon, and a list that grew the form
<Field id={id} label={label} error={error}>
  <div className={styles.search} data-expanded={expanded || undefined}>
    {expanded && <SearchIcon size={14} className={styles.searchIcon} />}
    <input id={id} role="combobox" aria-describedby={`${id}-error`} … />
  </div>
</Field>
```

## SearchSuggestions

Free text with earlier entries offered under the well. `value` and
`onChange(text)` carry what's typed, always. `suggestions` are strings,
most recent first; up to 8 that match show. `placeholder`, `disabled`,
`readOnly`, `maxLength`, `inputRef` and `onPicked` work as above.

`destinations`, `destination` and `onDestination(value)` add options that
aren't free text, listed first under their groups, with the suggestions
under the field's label. Only the register's Payee has them: a transfer's
account. A screen without such options leaves all three out.

- A suggestion is taken only with the arrow keys then Enter, or a click.
  Enter on typed text sends the form, so a suggestion never replaces what
  was typed unless the person picks it.
- There is no New row, no Tab pick and no disabled option; whatever is
  typed is already the value.
- Escape closes only the list.

```tsx
// Correct (share-field.tsx)
<Field label="Who owes it" error={error?.field === "name" ? error.message : undefined}>
  <SearchSuggestions
    inputRef={nameInput}
    value={name}
    suggestions={people}
    placeholder="Name or company"
    onChange={(value) => {
      setName(value);
      setError(null);
    }}
  />
</Field>

// Incorrect: the browser's datalist, drawn differently in each browser,
// in a borrowed well
<div className={moveStyles.amountInput}>
  <input id={nameId} list={listId} value={name} onChange={…} />
  <datalist id={listId}>
    {people.map((person) => <option key={person} value={person} />)}
  </datalist>
</div>
```

## SearchListChoices

A search over a list that never closes, where the row under the highlight
shows its choices: who down the list, what for them across the row. Taking
a choice is the whole action. It fills a [`Popover`](popovers.md) at
`size="form"` with `autoFocus={false}`, and takes `label` itself instead
of sitting in a `Field`.

`label`, `options` (`{ value, label }`), `choices`, `choice`, `onChoose`,
`editor`, `footer`, `createNoun`, `placeholder`, `maxLength`, `empty`.
Nothing else exists.

- `choices`: the columns, `{ value, label }` each, in the order they read
  ("Half", "All", "Custom"). Every row keeps every choice in its own
  column, so a row lighting up moves nothing.
- `choice(row, value)` returns how a row offers a choice: `name` (its
  accessible name, "Share half with Mom"), `pressed` (the choice as it
  stands, marked with a check whether or not the row is lit) and `label`
  (shown in place of the choice's word, such as the amount a custom share
  stands at). `null` leaves the choice out of that row. `row` is
  `{ kind: "option", option }` or `{ kind: "create", name }` for the New
  row.
- `onChoose(row, value)` takes the choice. It returns why the choice can't
  apply, shown under the row, or `null`.
- `editor: { choice, render(row) }`: the one choice that opens a field in
  the row instead of applying. `render` returns a
  `SearchListChoiceEditor`.
- `footer: { label, onSelect }`: a row under the list that undoes the
  choices ("Not shared"). Pass it only when there is something to undo. It
  stays put while the rows scroll, and is a row of the same grid, so the
  highlight a screen reader follows never leaves what the search controls.
- `createNoun`: a New row for a typed name no option has ("New person
  “Priya”"). Nothing is made until `onChoose` says so.

`SearchListChoiceEditor` takes `label`, `submitLabel`, `error`, `onSubmit`
and the input as `children`. It replaces the row's choices in place with
the input, a check and an X, and throws outside an `editor`.

What it does, with nothing for the screen to wire:

- Focus starts in the search and stays there. On a touch screen the list
  takes focus instead, so the keyboard doesn't cover it.
- One highlight follows the pointer and the arrow keys: ArrowDown and
  ArrowUp move between rows, ArrowRight (with the caret at the end of the
  text) and ArrowLeft between a row's choices. It opens on the first row,
  at its pressed choice or its first.
- Only the lit row shows its choices, as words. The lit choice is a filled
  chip with an edge. A click anywhere on a row takes the choice the
  pointer is over, or nearest; Enter takes the lit one. A tap on an unlit
  row lights it first.
- The editor closes on its X, Escape, or a click elsewhere in the list,
  none of which takes anything; Enter or its check submits. Opened by the
  pointer it slides in over 160ms; opened by the keyboard it is instant.
- An error under a row is part of that row: the row grows to hold it and
  the list scrolls it into view.
- Escape clears the search, then closes the popover (popovers.md).
- Its height at open is the least it keeps, so a search that narrows the
  list never pulls the popover's edge in ([rows.md](rows.md#nothing-moves)).
  The list scrolls inside a 320px cap.
- Rows and choices are 44px on touch, and the search's 16px text keeps the
  page from zooming.

```tsx
// Correct (share-field.tsx)
<SearchListChoices
  label="Who is this for"
  placeholder="Find or add a person"
  createNoun="person"
  options={people.map((item) => ({ value: item.id, label: item.name }))}
  choices={[
    { value: "half", label: "Half" },
    { value: "full", label: "All" },
    { value: "fixed", label: "Custom" },
  ]}
  choice={(row, value) => ({ name: `Share ${words[value]} with ${nameOf(row)}` })}
  onChoose={(row, value) => apply(row, value)}
  editor={{ choice: "fixed", render: (row) => <CustomShare … /> }}
  footer={shared ? { label: "Not shared", onSelect: clear } : undefined}
/>

// Incorrect: a hand-built list. Its own well, rows, keys and Escape,
// borrowed from field.module.css and search-list.module.css
<div className={field.well} data-well="">
  <input role="combobox" aria-expanded="true" className={field.input} … />
</div>
<div role="grid">{people.map((item) => <div className={list.option} … />)}</div>
```

**Decided** (share dropdown, from the prototype at `/playground/share-split`,
December 2026). Most shares are half with the same person, so the register's
empty Share cell is that share: it reads "Jordan $71.50" on hover or focus
and one click saves it. The usual person is the partner, or else whoever
was shared with last. A chevron at the cell's far edge opens every other
way: people by name in one flat list, with Half, All and Custom on the lit
row as words, no amounts, and Custom typed in the row. The half the cell
offered isn't offered again, and that person follows everyone else. Nothing
marks who is on Caishen, since it changes nothing about a share. Not shared
is a row under the people, shown only when there is a share to clear,
including bulk selections. Rejected: the two-pane picker this replaces
(people on the left, amounts for the highlighted one on the right), which
took two decisions for the common half; a cell that only opened the
dropdown; and amounts beside each choice, which made every row a row of
figures.
