"use client";

import { screenHref } from "~/components/workspace/routes";
import {
  ArrowRightLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyrightIcon,
  LandmarkIcon,
  SearchIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { IconButton } from "~/components/ui/icon-button";
import { Tag } from "~/components/ui/tag";
import { useRowSelection } from "~/components/ui/use-row-selection";
import selectionStyles from "~/components/ui/row-selection.module.css";
import {
  shortDay,
  money,
  type Category,
  type Funding,
  type Transaction,
} from "./model";
import { motion, MotionConfig } from "motion/react";
import { newId } from "~/components/budget/format";
import {
  AddGroupButton,
  AddToGroupButton,
  FirstGroupButton,
  isSystemGroup,
  useAddCategory,
  type Added,
} from "./add-category";
import { EASE, SETTLE_MS, useReorderDrag } from "./reorder-drag";
import { ActivityCell, activityColumn, type ActivityJump } from "./activity";
import { AssignedCell } from "./assigned";
import {
  CategoryNameCell,
  EditNamePopover,
  editableCategory,
  editableGroup,
} from "./category-edit";
import { FundingBar } from "./funding-bar";
import { useTransactionEntry, type DraftField } from "./transaction-entry";
import { TransactionEditor } from "./transaction-form";
import { RepaymentEditor } from "./repayment-editor";
import { ShareCell } from "./share-cell";
import { ClearedMark, clearedState } from "./cleared-mark";
import { MoveMoneyPopover } from "./move-money";
import { viewOf, type PlanView as PlanViewId } from "./plan-views";
import moveStyles from "./move-money.module.css";
import { useShellData } from "./shell-data";
import { TransactionActions, useReviewSelection } from "./transaction-review";
import styles from "./shell.module.css";
import editStyles from "./category-edit.module.css";
import type { Way } from "~/components/ui/action-bar";
import {
  Register,
  type RegisterColumn,
  type RegisterCells,
} from "~/components/ui/register";
import { RowCheckbox } from "~/components/ui/row-checkbox";
import { moveSelection } from "~/components/ui/move-selection";
import grid from "~/components/ui/register.module.css";

export function PlanView({
  view,
  onSelect,
  checked,
  onCheck,
  reveal,
  onJump,
  addingGroup,
  onAddingGroupChange,
}: {
  view: PlanViewId | null;
  onSelect: (id: string) => void;
  onJump: ActivityJump;
  checked: string[];
  onCheck: (ids: string[], value: boolean) => void;
  // A group or category to bring into view and focus, like one just added.
  reveal: Added | null;
  // The Category header's add-group form, which the shell opens with N too.
  addingGroup: boolean;
  onAddingGroupChange: (open: boolean) => void;
}) {
  const shell = useShellData();
  const selectionStyle = useRowSelection(checked);
  const [closed, setClosed] = useState<string[]>([]);
  // The group whose rename popover is open.
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  // A category just dropped into a folded group, which opens to show it.
  const [landed, setLanded] = useState<{ id: string; group: string } | null>(
    null,
  );
  useEffect(() => {
    if (!landed) return;
    const row = document.querySelector(
      `[data-row][data-id="${CSS.escape(landed.id)}"]`,
    );
    row?.scrollIntoView({ block: "nearest" });
    // Long enough for the highlight to play out.
    const timer = setTimeout(() => setLanded(null), 1000);
    return () => clearTimeout(timer);
  }, [landed]);
  const toggle = (id: string) =>
    setClosed((values) =>
      values.includes(id)
        ? values.filter((value) => value !== id)
        : [...values, id],
    );
  // A new category's row, or a new group's header.
  const revealGroup =
    reveal?.type === "group"
      ? reveal.name
      : shell.categories.find((item) => item.id === reveal?.id)?.group;
  // Opens a closed group first, then focuses the target once it renders,
  // once: closing the group again afterwards keeps it closed.
  const revealed = useRef<Added | null>(null);
  useEffect(() => {
    if (!reveal || !revealGroup || revealed.current === reveal) return;
    if (closed.includes(revealGroup)) {
      setClosed((values) => values.filter((value) => value !== revealGroup));
      return;
    }
    const target = document.querySelector<HTMLElement>(
      reveal.type === "group"
        ? `[data-group-toggle="${CSS.escape(reveal.name)}"]`
        : `[data-row][data-id="${CSS.escape(reveal.id)}"]`,
    );
    if (!target) return;
    revealed.current = reveal;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  }, [reveal, revealGroup, closed]);
  // A view keeps only its categories, and only the groups that still have
  // some; group totals add up what's showing.
  const focus = view ? viewOf(view) : null;
  const groups = focus
    ? shell.groups
        .map((group) => ({
          ...group,
          categories: group.categories.filter(focus.matches),
        }))
        .filter((group) => group.categories.length)
    : shell.groups;
  const { send } = useAddCategory();
  const reorder = useReorderDrag({
    ids: groups.map((group) => group.id),
    enabled: groups.length > 1,
    onDrop: (order, id, done) => {
      // A view hides some groups; they keep their places around the ones
      // showing.
      const showing = new Set(order);
      let next = 0;
      const names = shell.groups.map((group) =>
        showing.has(group.id) ? order[next++]! : group.id,
      );
      const blocked = send(
        { type: "group.reorder", id: newId(), names },
        // A group's id is its name.
        `Moved ${id}`,
        done,
      );
      if (blocked) done();
    },
  });
  const byId = new Map(groups.map((group) => [group.id, group]));
  // Categories drag across the whole plan, so they're one list: each group's
  // header, then its categories.
  const headers = new Map(groups.map((group) => [headerKey(group.id), group]));
  const categoryById = new Map(
    groups.flatMap((group) =>
      group.categories.map((category) => [category.id, category] as const),
    ),
  );
  const groupOf = new Map(
    groups.flatMap((group) =>
      group.categories.map((category) => [category.id, group] as const),
    ),
  );
  const entries = groups.flatMap((group) => [
    headerKey(group.id),
    ...group.categories.map((category) => category.id),
  ]);
  // Shut, or empty, so a drop lands on its header rather than opening it.
  const isFolded = (group: (typeof groups)[number], id: string) =>
    group.categories.length === 0 ||
    (closed.includes(group.id) &&
      group.categories.some((category) => category.id !== id));
  const moving = useReorderDrag({
    ids: entries,
    enabled: categoryById.size > 0,
    places: (id, list, by) => {
      const source = groupOf.get(id);
      const own = list?.querySelector<HTMLElement>(categorySlot(id));
      if (!source || !own?.parentElement) return [];
      // Card, loan, and partner categories stay in their group; nothing
      // else goes into one of those groups.
      const pinned = isSystemGroup(source);
      const listGap = parseFloat(getComputedStyle(own.parentElement).marginTop);
      // The dragged row stays where it was, as a placeholder, so the plan
      // keeps its shape: each place is measured as it stands.
      const settled = (element: HTMLElement) => offsetIn(element, list);
      const headerOf = (group: { id: string }) =>
        list.querySelector<HTMLElement>(
          `[data-reorder-header="${CSS.escape(group.id)}"]`,
        );
      const rest = entries.filter((entry) => entry !== id);
      return entries.map((_, index) => {
        const before = rest[index - 1];
        if (before === undefined) return null;
        const group = headers.get(before) ?? groupOf.get(before);
        if (!group || (pinned ? group !== source : isSystemGroup(group)))
          return null;
        if (isFolded(group, id)) {
          // A folded group takes the drop on its header, at the group's end,
          // and stays folded. Keys skip it, so the row stays in view.
          const after = rest[index];
          const last = after === undefined || headers.has(after);
          const empty = group.categories.length === 0;
          if (by === "keys" || !last || (headers.has(before) && !empty))
            return null;
          const header = headerOf(group);
          return header && settled(header);
        }
        if (headers.has(before)) {
          // The first place in an open group.
          const header = headerOf(group);
          return header && settled(header) + header.offsetHeight + listGap;
        }
        const row = list.querySelector<HTMLElement>(categorySlot(before));
        return row && settled(row) + row.offsetHeight;
      });
    },
    onDrop: (order, id, done) => {
      const at = order.indexOf(id);
      let from = at;
      while (from > 0 && !headers.has(order[from]!)) from--;
      let to = at;
      while (to < order.length && !headers.has(order[to]!)) to++;
      const target = headers.get(order[from]!);
      const category = categoryById.get(id);
      if (!target || !category) return done();
      if (isFolded(target, id)) {
        setClosed((values) => values.filter((value) => value !== target.id));
        setLanded({ id, group: target.id });
      }
      const categoryIds = order.slice(from + 1, to);
      const blocked =
        category.group === target.id
          ? send(
              {
                type: "category.reorder",
                id: newId(),
                group: target.id,
                categoryIds,
              },
              `Moved ${category.name}`,
              done,
            )
          : send(
              {
                type: "category.move",
                id: newId(),
                categoryId: id,
                group: target.id,
                categoryIds,
              },
              `Moved ${category.name} to ${target.name}`,
              done,
            );
      if (blocked) done();
    },
  });
  // Each group's categories as the drag has them.
  const shown = new Map<string, string[]>();
  let showing: string[] = [];
  for (const entry of moving.order) {
    const group = headers.get(entry);
    if (group) shown.set(group.id, (showing = []));
    else showing.push(entry);
  }
  // While a category is dragged, its group keeps it as a placeholder, and a
  // gap opens where it would land, unless that's where it already is.
  const draggingId = moving.drag?.id;
  const moved =
    draggingId !== undefined &&
    moving.order.indexOf(draggingId) !== entries.indexOf(draggingId);
  const rowsOf = (group: (typeof groups)[number]): PlanRow[] => {
    const rows: PlanRow[] = (shown.get(group.id) ?? []).map((id) => ({
      id,
      kind: id === draggingId ? "gap" : "row",
    }));
    if (draggingId === undefined || groupOf.get(draggingId) !== group)
      return rows;
    const original = group.categories.map((category) => category.id);
    const previous = original[original.indexOf(draggingId) - 1];
    const at = previous
      ? rows.findIndex((row) => row.id === previous && row.kind === "row") + 1
      : 0;
    rows.splice(at, 0, { id: draggingId, kind: "placeholder" });
    return moved ? rows : rows.filter((row) => row.kind !== "gap");
  };
  if (!shell.groups.length) {
    return (
      <Empty title="Give every dollar a job." action={<FirstGroupButton />}>
        Start with a category group, like Bills, then add the categories that go
        in it.
      </Empty>
    );
  }
  if (focus && !groups.length) {
    return (
      <Empty title={focus.empty.title} icon={CheckIcon} done>
        {focus.empty.body}
      </Empty>
    );
  }
  const totals = (group: (typeof groups)[number]) => {
    const sum = (pick: (category: Category) => number) =>
      group.categories.reduce((total, item) => total + pick(item), 0);
    return (
      <>
        <span className={styles.numeric} data-optional>
          {money(sum((item) => item.assigned))}
        </span>
        <span className={styles.numeric} data-optional>
          {money(sum((item) => item.activity))}
        </span>
        <span className={styles.numeric} data-available>
          {money(sum((item) => item.available))}
        </span>
      </>
    );
  };
  const dragged = reorder.drag && byId.get(reorder.drag.id);
  const draggedCategory = moving.drag && categoryById.get(moving.drag.id);
  const intoFolded =
    draggedCategory &&
    groups.find(
      (group) =>
        shown.get(group.id)?.includes(draggedCategory.id) &&
        isFolded(group, draggedCategory.id),
    );
  // The column header's controls cover every group showing.
  const everyId = groups.flatMap((group) =>
    group.categories.map((item) => item.id),
  );
  const checkedCount = everyId.filter((id) => checked.includes(id)).length;
  const anyOpen = groups.some(
    (group) => group.categories.length > 0 && !closed.includes(group.id),
  );
  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={(node) => {
          reorder.listRef.current = node;
          moving.listRef.current = node;
        }}
        className={`${styles.list} ${styles.planList} ${selectionStyles.list}`}
        {...selectionStyle.listProps}
        style={
          {
            "--activity-column": activityColumn([
              ...shell.categories.map((category) => category.activity),
              ...shell.groups.map((group) =>
                group.categories.reduce(
                  (total, item) => total + item.activity,
                  0,
                ),
              ),
            ]),
          } as CSSProperties
        }
        role="group"
        aria-label="Categories"
        data-selecting={checked.length > 0 || undefined}
        data-dragging={reorder.drag || moving.drag ? true : undefined}
        data-settling={reorder.settling || undefined}
        onKeyDown={(event) => {
          const focused =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
          // Alt+Up and Alt+Down move the focused group.
          const groupName = focused?.dataset.groupToggle;
          if (
            event.altKey &&
            groupName &&
            (event.key === "ArrowUp" || event.key === "ArrowDown")
          ) {
            event.preventDefault();
            reorder.nudge(groupName, event.key === "ArrowUp" ? -1 : 1);
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>(
                  `[data-group-toggle="${CSS.escape(groupName)}"]`,
                )
                ?.focus(),
            );
            return;
          }
          // Alt+Up and Alt+Down move the focused category, into the next
          // group from either end of its own.
          const id = focused?.dataset.id;
          if (
            event.altKey &&
            id &&
            (event.key === "ArrowUp" || event.key === "ArrowDown")
          ) {
            event.preventDefault();
            moving.nudge(id, event.key === "ArrowUp" ? -1 : 1);
            requestAnimationFrame(() =>
              moving.listRef.current
                ?.querySelector<HTMLElement>(
                  `[data-row][data-id="${CSS.escape(id)}"]`,
                )
                ?.focus(),
            );
            return;
          }
          // x toggles the focused row's checkbox, like Linear.
          if (event.key === "x" && id) {
            event.preventDefault();
            onCheck([id], !checked.includes(id));
            return;
          }
          moveSelection(event);
        }}
      >
        <div className={`${styles.columns} ${styles.columnHeader}`}>
          {everyId.length > 0 && (
            <RowCheckbox
              label="Select all categories"
              state={
                checkedCount === 0
                  ? false
                  : checkedCount === everyId.length
                    ? true
                    : "mixed"
              }
              // With anything checked, the box clears the selection.
              onChange={() => onCheck(everyId, checkedCount === 0)}
            />
          )}
          <span className={styles.groupName}>
            <button
              type="button"
              className={styles.groupToggle}
              aria-expanded={anyOpen}
              aria-label={anyOpen ? "Collapse all groups" : "Expand all groups"}
              onClick={() =>
                setClosed(anyOpen ? shell.groups.map((group) => group.id) : [])
              }
            >
              <ChevronDownIcon
                size={12}
                strokeWidth={2.5}
                className={styles.groupCaret}
                aria-hidden
              />
              <span aria-hidden>Category</span>
            </button>
            <span className={styles.headerAdd}>
              <AddGroupButton
                open={addingGroup}
                onOpenChange={onAddingGroupChange}
              />
            </span>
          </span>
          <span className={styles.numeric} data-optional aria-hidden>
            Assigned
          </span>
          <span className={styles.numeric} data-optional aria-hidden>
            Activity
          </span>
          <span className={styles.numeric} data-available aria-hidden>
            Available
          </span>
        </div>
        {reorder.order.map((groupId) => {
          const group = byId.get(groupId);
          if (!group) return null;
          const ids = group.categories.map((item) => item.id);
          const order = rowsOf(group);
          // A group with no categories stays folded; its header's + adds one.
          // A dragged category doesn't open a folded group, only a drop
          // does. Every group folds while one is dragged.
          const open =
            order.length > 0 &&
            !closed.includes(group.id) &&
            !(draggingId && isFolded(group, draggingId)) &&
            !reorder.drag;
          // An empty group has nothing to show, but its caret still turns
          // when it's toggled.
          const expanded =
            ids.length > 0 ? open : !closed.includes(group.id) && !reorder.drag;
          const count = ids.filter((id) => checked.includes(id)).length;
          const editable = editableGroup(group);
          return (
            <motion.div
              key={group.id}
              data-reorder-slot
              layout={
                reorder.animating || moving.animating ? "position" : false
              }
              transition={{ duration: SETTLE_MS / 1000, ease: EASE }}
            >
              {reorder.drag?.id === group.id ? (
                <div className={styles.dropSlot} aria-hidden />
              ) : (
                <div
                  className={styles.rowWrap}
                  data-reorder-header={group.id}
                  data-drop-target={intoFolded === group || undefined}
                  onPointerDown={(event) => reorder.start(event, group.id)}
                  onContextMenu={(event) => {
                    if (!editable) return;
                    event.preventDefault();
                    setEditingGroup(group.id);
                  }}
                >
                  {ids.length > 0 && (
                    <RowCheckbox
                      label={`Select ${group.name}`}
                      state={
                        count === 0
                          ? false
                          : count === ids.length
                            ? true
                            : "mixed"
                      }
                      onChange={() => onCheck(ids, count < ids.length)}
                    />
                  )}
                  {/* The whole header toggles the group for the pointer; the
                    caret is the button, so the name and the + beside it can
                    be ones too. */}
                  <div
                    className={`${styles.columns} ${styles.groupRow}`}
                    onClick={(event) => {
                      if (!(event.target as Element).closest("button"))
                        toggle(group.id);
                    }}
                  >
                    <span className={styles.groupName}>
                      <button
                        type="button"
                        className={`${styles.groupToggle} ${styles.caretOnly}`}
                        aria-label={group.name}
                        aria-expanded={expanded}
                        aria-keyshortcuts={
                          reorder.enabled
                            ? "Alt+ArrowUp Alt+ArrowDown"
                            : undefined
                        }
                        data-group-toggle={group.name}
                        onClick={() => toggle(group.id)}
                      >
                        <ChevronDownIcon
                          size={12}
                          strokeWidth={2.5}
                          className={styles.groupCaret}
                          aria-hidden
                        />
                      </button>
                      {editable ? (
                        <EditNamePopover
                          editing={{
                            type: "group",
                            name: group.name,
                            categories: shell.categories.filter(
                              (item) => item.group === group.name,
                            ),
                          }}
                          open={editingGroup === group.id}
                          onOpenChange={(open) =>
                            setEditingGroup(open ? group.id : null)
                          }
                          onDeleted={(ids) => onCheck(ids, false)}
                        >
                          <button
                            type="button"
                            className={editStyles.name}
                            aria-label={`Edit ${group.name}`}
                          >
                            <span className={styles.truncate}>
                              {group.name}
                            </span>
                          </button>
                        </EditNamePopover>
                      ) : (
                        <span className={styles.truncate}>{group.name}</span>
                      )}
                      {!isSystemGroup(group) && (
                        <span className={styles.groupAdd} data-no-drag>
                          <AddToGroupButton group={group.name} />
                        </span>
                      )}
                    </span>
                    {totals(group)}
                  </div>
                </div>
              )}
              {open && (
                <PlanCategoryList
                  rows={order}
                  landed={landed?.group === group.id ? landed.id : null}
                  categories={categoryById}
                  drag={moving}
                  checked={checked}
                  selectionStyle={selectionStyle}
                  onCheck={onCheck}
                  onSelect={onSelect}
                  onJump={onJump}
                />
              )}
            </motion.div>
          );
        })}
        {draggedCategory && (
          <motion.div
            className={styles.categoryGap}
            style={{ y: moving.gap }}
            data-header={intoFolded ? true : undefined}
            data-idle={moved ? undefined : true}
            aria-hidden
          />
        )}
        {draggedCategory && (
          <motion.div
            className={styles.categoryGhost}
            style={{ y: moving.y }}
            initial={{ scale: 1 }}
            // Over a folded group it gives way to the ringed header it's
            // going into.
            // Sent back, it settles into its placeholder and dissolves.
            animate={
              intoFolded || moving.returning
                ? { scale: moving.returning ? 1 : 0.98, opacity: 0 }
                : { scale: 1.01, opacity: 1 }
            }
            transition={{
              duration: moving.returning ? 0.18 : 0.15,
              ease: EASE,
            }}
            aria-hidden
          >
            <div className={`${styles.columns} ${styles.row}`}>
              <PlanCategoryContents category={draggedCategory} />
            </div>
          </motion.div>
        )}
        {dragged && (
          <motion.div
            className={styles.groupGhost}
            style={{ y: reorder.y }}
            initial={{ scale: 1 }}
            animate={{ scale: 1.01 }}
            transition={{ duration: 0.15, ease: EASE }}
            aria-hidden
          >
            <div className={`${styles.columns} ${styles.groupRow}`}>
              <span className={styles.groupName}>
                <span className={styles.groupToggle}>
                  <ChevronDownIcon
                    size={12}
                    strokeWidth={2.5}
                    className={styles.groupCaret}
                  />
                  <span className={styles.truncate}>{dragged.name}</span>
                </span>
              </span>
              {totals(dragged)}
            </div>
          </motion.div>
        )}
      </div>
    </MotionConfig>
  );
}

type PlanRow = { id: string; kind: "row" | "placeholder" | "gap" };

function PlanCategoryList({
  rows,
  categories,
  drag,
  landed,
  checked,
  selectionStyle,
  onCheck,
  onSelect,
  onJump,
}: Pick<
  Parameters<typeof PlanView>[0],
  "checked" | "onCheck" | "onSelect" | "onJump"
> & {
  rows: PlanRow[];
  categories: Map<string, Category>;
  // The plan's category drag, which can bring in a category from another
  // group.
  drag: ReturnType<typeof useReorderDrag>;
  selectionStyle: ReturnType<typeof useRowSelection>;
  // The category just dropped in while the group was folded.
  landed: string | null;
}) {
  // The category whose rename popover is open.
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div
      className={styles.categoryList}
      data-opened={landed ? true : undefined}
    >
      {rows.map(({ id, kind }) => {
        const category = categories.get(id);
        if (!category) return null;
        const isChecked = checked.includes(id);
        if (kind === "placeholder")
          return (
            <motion.div
              key={`placeholder:${id}`}
              data-reorder-slot
              data-reorder-category={id}
              className={styles.rowWrap}
              layout={drag.animating ? "position" : false}
              transition={{ duration: SETTLE_MS / 1000, ease: EASE }}
            >
              <div
                className={`${styles.columns} ${styles.row} ${styles.categoryPlaceholder}`}
                data-returning={drag.returning || undefined}
                aria-hidden
              >
                <PlanCategoryContents category={category} />
              </div>
            </motion.div>
          );
        // The gap keeps the category's key, so the row it becomes on a drop
        // is already in place.
        return (
          <motion.div
            key={id}
            data-reorder-slot
            data-reorder-category={kind === "row" ? id : undefined}
            data-landed={landed === id || undefined}
            className={`${styles.rowWrap} ${selectionStyles.row}`}
            {...selectionStyle.rowProps(id)}
            // A right-click anywhere on the row opens the rename popover,
            // in place of the browser's menu.
            onContextMenu={(event) => {
              if (!editableCategory(category)) return;
              event.preventDefault();
              setEditing(id);
            }}
            layout={drag.animating ? "position" : false}
            transition={{ duration: SETTLE_MS / 1000, ease: EASE }}
          >
            {kind === "gap" ? (
              // Holds the place; the plan draws the gap over it.
              <div className={styles.categoryDropSlot} aria-hidden />
            ) : (
              <>
                <RowCheckbox
                  label={`Select ${category.name}`}
                  state={isChecked}
                  onChange={() => onCheck([id], !isChecked)}
                />
                <button
                  type="button"
                  data-row
                  data-id={id}
                  className={`${styles.columns} ${styles.row}`}
                  aria-current={
                    checked.length === 1 && checked[0] === id
                      ? "true"
                      : undefined
                  }
                  aria-keyshortcuts={
                    drag.enabled ? "Alt+ArrowUp Alt+ArrowDown" : undefined
                  }
                  onPointerDown={(event) => drag.start(event, id)}
                  onClick={() => onSelect(id)}
                >
                  <PlanCategoryContents category={category} placeholder />
                </button>
                <CategoryNameCell
                  category={category}
                  open={editing === id}
                  onOpenChange={(open) => setEditing(open ? id : null)}
                  onPointerDown={(event) => drag.start(event, id)}
                  onDeleted={(ids) => onCheck(ids, false)}
                />
                <AssignedCell category={category} />
                <ActivityCell category={category} onJump={onJump} />
                <MoveMoneyPopover category={category} align="end">
                  <button
                    type="button"
                    className={moveStyles.pillButton}
                    aria-label={`${money(category.available)} available in ${category.name}. ${
                      category.available < 0
                        ? "Cover overspending"
                        : "Move money"
                    }`}
                  >
                    <AvailablePill category={category} />
                  </button>
                </MoveMoneyPopover>
              </>
            )}
          </motion.div>
        );
      })}
    </div>
  );
}

const headerKey = (groupId: string) => `group:${groupId}`;
const categorySlot = (id: string) =>
  `[data-reorder-category="${CSS.escape(id)}"]`;

// The element's top within the list, before any transform moves it.
function offsetIn(element: HTMLElement, list: HTMLElement) {
  let top = 0;
  for (
    let node: HTMLElement | null = element;
    node && node !== list;
    node = node.offsetParent as HTMLElement | null
  )
    top += node.offsetTop;
  return top;
}

function PlanCategoryContents({
  category,
  placeholder = false,
}: {
  category: Category;
  placeholder?: boolean;
}) {
  return (
    <>
      <span className={styles.rowName}>
        <FundingBar category={category}>
          <span className={styles.truncate}>{category.name}</span>
        </FundingBar>
      </span>
      <span
        className={`${styles.numeric} ${styles.muted}`}
        data-optional
        aria-hidden
      >
        <span className={placeholder ? moveStyles.placeholder : undefined}>
          {money(category.assigned)}
        </span>
      </span>
      <span
        className={`${styles.numeric} ${styles.muted}`}
        data-optional
        aria-hidden
      >
        <span className={placeholder ? moveStyles.placeholder : undefined}>
          {money(category.activity)}
        </span>
      </span>
      <span className={styles.numeric} aria-hidden>
        <span className={placeholder ? moveStyles.placeholder : undefined}>
          <AvailablePill category={category} />
        </span>
      </span>
    </>
  );
}

const fundingLabel: Record<Funding, string> = {
  funded: "Funded",
  underfunded: "Underfunded",
  overspent: "Overspent",
  credit: "Overspent on credit",
  snoozed: "Target snoozed",
  empty: "No money assigned",
};

export function FundingRing({
  category,
  size = 14,
}: {
  category: Category;
  size?: number;
}) {
  const state = category.funding;
  const ratio = category.fundedRatio;
  const radius = 5;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      className={styles.ring}
      data-state={state}
      role="img"
      aria-label={fundingLabel[state]}
    >
      {state === "funded" || state === "overspent" || state === "credit" ? (
        <>
          <circle cx="7" cy="7" r="6" className={styles.ringFill} />
          {state === "funded" ? (
            <path d="M4.5 7.2 6.2 8.8 9.5 5.4" className={styles.ringMark} />
          ) : (
            <path d="M7 4v3.6M7 9.6v.01" className={styles.ringMark} />
          )}
        </>
      ) : (
        <>
          <circle
            cx="7"
            cy="7"
            r="6"
            className={styles.ringTrack}
            strokeDasharray={
              state === "empty" || state === "snoozed" ? "1.6 1.6" : undefined
            }
          />
          {state === "snoozed" && (
            <path d="M5 7h4" className={styles.ringSnooze} />
          )}
          {state === "underfunded" && (
            <circle
              cx="7"
              cy="7"
              r={radius / 2}
              className={styles.ringArc}
              strokeWidth={radius}
              strokeDasharray={`${(ratio * circumference) / 2} ${circumference}`}
              transform="rotate(-90 7 7)"
            />
          )}
        </>
      )}
    </svg>
  );
}

export function AvailablePill({
  category,
}: {
  category: Pick<Category, "funding" | "available">;
}) {
  return (
    <span className={styles.pill} data-state={category.funding}>
      {money(category.available)}
    </span>
  );
}

function matches(item: Transaction, query: string, accountName?: string) {
  const text = query.toLowerCase();
  return [
    item.payee,
    item.memo,
    item.categoryLabel,
    item.shareLabel,
    accountName,
    money(Math.abs(item.amount)),
  ].some((value) => value?.toLowerCase().includes(text));
}

const registerEditFields: Record<string, DraftField> = {
  date: "date",
  payee: "payee",
  category: "categoryId",
  share: "counterpartyShare",
  memo: "memo",
  outflow: "outflow",
  inflow: "inflow",
};

export function RegisterView({
  accountId,
  reviewOnly,
  query,
  selectedId,
  revealId,
  onSelect,
  checked,
  onCheck,
  onJump,
  back,
}: {
  accountId: string | null;
  reviewOnly: boolean;
  query: string;
  selectedId: string | null;
  revealId: string | null;
  onSelect: (id: string) => void;
  checked: string[];
  onCheck: (ids: string[], value: boolean) => void;
  onJump: (transaction: NonNullable<Transaction["counterpart"]>) => void;
  back: Way | null;
}) {
  const { transactions, accounts } = useShellData();
  const entry = useTransactionEntry();
  const { session } = entry;
  const register = useRef<HTMLDivElement>(null);
  const revealSpace = useRef<HTMLDivElement>(null);
  const accountNames = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.name])),
    [accounts],
  );
  const accountName = (id: string | null) => accountNames.get(id ?? "");
  const account = accounts.find((item) => item.id === accountId);
  const connection = account?.connection;
  // An excluded account's history shows only in its own register.
  const excluded = useMemo(
    () =>
      new Set(
        accounts
          .filter((item) => item.inactive === "excluded")
          .map((item) => item.id),
      ),
    [accounts],
  );
  const search = query.trim();
  // A register spans every month; To review and search only narrow it.
  const rows = useMemo(
    () =>
      transactions.filter(
        (item) =>
          (accountId
            ? item.accountId === accountId
            : !excluded.has(item.accountId ?? "")) &&
          (!reviewOnly || item.needsReview) &&
          (!search ||
            matches(item, search, accountNames.get(item.accountId ?? ""))),
      ),
    [transactions, accountId, excluded, reviewOnly, search, accountNames],
  );
  const [pendingOpen, setPendingOpen] = useState(true);
  const pending = rows.filter((item) => item.pendingImport);
  const entered = rows.filter((item) => !item.pendingImport);
  const revealRow = rows.find((item) => item.id === revealId);
  const canReveal = Boolean(
    selectedId === revealId &&
    revealRow &&
    (!revealRow.pendingImport || pendingOpen),
  );
  useLayoutEffect(() => {
    if (!revealId || !canReveal) return;
    const row = register.current?.querySelector<HTMLButtonElement>(
      `[data-transaction-row="${CSS.escape(revealId)}"]`,
    );
    const content = register.current?.closest("main");
    const space = revealSpace.current;
    if (!row || !content || !space) return;

    const bounds = row.getBoundingClientRect();
    const top = Math.max(
      0,
      content.scrollTop +
        bounds.top +
        bounds.height / 2 -
        content.getBoundingClientRect().top -
        content.clientHeight / 2,
    );
    const originalHeight = content.scrollHeight;
    const neededHeight = top + content.clientHeight;
    if (neededHeight > originalHeight) {
      // First fill the action bar's auto margin, then keep only the room needed.
      space.style.height = `${content.clientHeight}px`;
      space.style.height = `${Math.max(
        0,
        Math.ceil(content.clientHeight + neededHeight - content.scrollHeight),
      )}px`;
    }
    content.scrollTop = top;

    // Keep the extra room until removing it won't clamp the scroll position.
    const releaseSpace = () => {
      if (content.scrollTop + content.clientHeight <= originalHeight)
        space.style.height = "0px";
    };
    content.addEventListener("scroll", releaseSpace, { passive: true });
    return () => {
      content.removeEventListener("scroll", releaseSpace);
      space.style.height = "0px";
    };
  }, [revealId, canReveal]);
  const entries = [...entered].sort(
    (a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id),
  );
  // A collapsed heading's rows can't be selected.
  const selection = useReviewSelection({
    rows: pendingOpen ? rows : entered,
    checked,
    onCheck,
  });
  // In the register the editor takes its transaction's row. A new one, or one
  // this filter hides, opens at the top.
  const editingId = session?.rowId;
  // A repayment opens in place too, as a note on what it is; it closes when
  // the selection moves on.
  const [repaymentId, setRepaymentId] = useState<string | null>(null);
  if (repaymentId && repaymentId !== selectedId) setRepaymentId(null);
  const closeRepayment = () => setRepaymentId(null);
  const inPlace =
    session && rows.some((item) => item.id === editingId)
      ? editingId
      : undefined;
  const empty = reviewOnly ? (
    <Empty title="Everything here is reviewed." icon={CheckIcon} done>
      New bank imports will show up as they arrive.
    </Empty>
  ) : (
    <Empty title="No transactions yet.">
      {account?.inactive
        ? "Nothing was recorded here before it left your budget."
        : connection
          ? `New transactions from ${connection.institution} show up here as they import.`
          : accountId
            ? "Add one to start tracking this account."
            : "Add one, or connect a bank, to start tracking your money."}
    </Empty>
  );
  const noMatch = search ? (
    <Empty title={`No transactions match “${search}”.`} icon={SearchIcon}>
      Search looks at payees, memos, categories, and amounts in every month.
    </Empty>
  ) : undefined;
  // Every row, the headers, and the editor share one grid, so each field
  // sits under the column it fills.
  const accountColumn = !accountId;
  const cells = (item: Transaction): RegisterCells => {
    const mark = clearedState(item);
    const statusMark = <ClearedMark state={mark} />;
    // YNAB's C column: a transaction flips between cleared and uncleared in
    // place, until reconciling locks it.
    const togglesCleared =
      !item.reconciled && item.actions.edit === "transaction";
    return {
      label: item.payee,
      review: item.needsReview ? "Needs review" : undefined,
      attributes: {
        "data-transaction-row": item.id,
        "data-pending": mark === "pending" || undefined,
      },
      openColumns: Object.keys(registerEditFields).filter(
        (column) => column !== "category" || !item.categoryNotNeeded,
      ),
      content: (
        <>
          {accountColumn && (
            <span
              className={styles.rowName}
              data-column="account"
              data-optional
            >
              <span className={`${styles.truncate} ${styles.faint}`}>
                {accountName(item.accountId) ?? "Unlinked bank account"}
              </span>
            </span>
          )}
          <span className={styles.rowName} data-column="date" data-optional>
            <span className={`${styles.truncate} ${styles.muted}`}>
              {shortDay(item.date)}
            </span>
          </span>
          <span
            className={styles.rowName}
            data-column="payee"
            data-jump={Boolean(item.counterpart) || undefined}
          >
            <span className={styles.truncate}>{item.payee}</span>
          </span>
          <span className={styles.truncate} data-column="category">
            {item.needsCategory ? (
              <Tag tone="attention">{item.categoryLabel}</Tag>
            ) : (
              <span className={styles.muted}>{item.categoryLabel}</span>
            )}
            {item.forMonth && (
              <span className={styles.faint}> · {item.forMonth}</span>
            )}
          </span>
          {/* The Share cell's control sits over the row, in ShareCell. */}
          <span data-column="share" aria-hidden />
          <span
            className={`${styles.truncate} ${styles.faint}`}
            data-column="memo"
            data-roomy
          >
            {item.memo}
          </span>
          <span
            className={grid.numeric}
            data-column="outflow"
            data-empty={item.amount < 0 ? undefined : true}
          >
            {item.amount < 0 && money(-item.amount)}
          </span>
          <span
            className={grid.numeric}
            data-column="inflow"
            data-empty={item.amount >= 0 ? undefined : true}
            data-inflow={item.amount > 0 || undefined}
          >
            {item.amount >= 0 && money(item.amount)}
          </span>
          <span className={grid.statusCell} data-column="status">
            {/* A toggle shows its mark over the row, below; the row
                  still says its status. */}
            {togglesCleared ? (
              <span className="sr-only">{statusMark}</span>
            ) : (
              statusMark
            )}
          </span>
        </>
      ),
      controls: (
        <>
          <ShareCell row={item} accountColumn={accountColumn} />
          {togglesCleared && (
            <div className={`${grid.columns} ${grid.clearedActions}`}>
              <span className={grid.clearedSlot}>
                <IconButton
                  size="sm"
                  label={item.cleared ? "Mark uncleared" : "Mark cleared"}
                  onClick={() => entry.toggleCleared(item.id)}
                >
                  <ClearedMark state={mark} labeled={false} />
                </IconButton>
              </span>
            </div>
          )}
          {item.counterpart && (
            <div className={`${grid.columns} ${grid.rowActions}`}>
              <span className={grid.counterpartAction}>
                <IconButton
                  asChild
                  label={`View in ${item.counterpart.accountName}`}
                  size="sm"
                >
                  <a
                    href={`${screenHref({ type: "register", accountId: item.counterpart.accountId })}?${new URLSearchParams(
                      {
                        transaction: item.counterpart.id,
                        month: item.counterpart.date.slice(0, 7),
                      },
                    ).toString()}`}
                    onClick={(event) => {
                      if (
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      onJump(item.counterpart!);
                    }}
                  >
                    <ArrowRightLeftIcon aria-hidden />
                  </a>
                </IconButton>
              </span>
              <span
                aria-hidden
                className={`${grid.numeric} ${grid.actionAmountSizer}`}
              >
                {money(Math.abs(item.amount))}
              </span>
            </div>
          )}
        </>
      ),
    };
  };
  return (
    <Register
      ref={register}
      aria-label="Transactions"
      data-accounts={accountColumn || undefined}
      columns={registerColumns(accountColumn)}
      layout={registerLayout(accountColumn)}
      rows={[...pending, ...entries]}
      cells={cells}
      checkable={(row) => row.actions.select}
      selectedId={selectedId}
      onSelect={onSelect}
      checked={checked}
      onCheck={onCheck}
      onOpen={(row, column) => {
        if (selection.actions.edit?.id !== row.id || session) return;
        if (selection.actions.edit.kind === "repayment") {
          setRepaymentId(row.id);
        } else {
          entry.start({
            transactionId: row.id,
            field: column ? registerEditFields[column] : undefined,
          });
        }
      }}
      editingId={
        inPlace ?? repaymentId ?? (session ? (session.rowId ?? "new") : null)
      }
      renderEditor={(row) =>
        row?.id === repaymentId && row.repayment ? (
          <RepaymentEditor
            transaction={{ ...row, repayment: row.repayment }}
            accountName={
              accountColumn
                ? (accountName(row.accountId) ?? "Unlinked bank account")
                : undefined
            }
            onClose={closeRepayment}
          />
        ) : (
          <TransactionEditor accountColumn={accountColumn} />
        )
      }
      sections={[
        {
          key: "pending",
          label: "Pending",
          "aria-label": "Pending transactions",
          rows: pending,
          open: pendingOpen,
          onOpenChange: setPendingOpen,
        },
      ]}
      empty={empty}
      noMatch={noMatch}
      actionBar={
        <>
          <div ref={revealSpace} className={styles.revealSpace} aria-hidden />
          <TransactionActions
            selection={selection}
            onCheck={onCheck}
            back={back}
          />
        </>
      }
    />
  );
}

// A register's Category track, which never narrows past a "Needs
// category" Tag, so the one label asking the user to act reads whole.
export const categoryTrack = "minmax(7.5rem, 1fr)";

// The register's columns, shared by its rows and the loading skeleton. All
// accounts leads with an Account column, since that's what a new entry picks
// first.
export function registerColumns(accountColumn: boolean): RegisterColumn[] {
  return [
    ...(accountColumn
      ? [{ key: "account", label: "Account", optional: true }]
      : []),
    { key: "date", label: "Date", optional: true },
    { key: "payee", label: "Payee" },
    { key: "category", label: "Category" },
    { key: "share", label: "Share" },
    { key: "memo", label: "Memo", roomy: true },
    {
      key: "outflow",
      numeric: true,
      label: (
        <span
          className={grid.numeric}
          data-column="outflow"
          data-wide
          aria-hidden
        >
          Outflow
        </span>
      ),
    },
    {
      key: "inflow",
      numeric: true,
      label: (
        <span
          className={grid.numeric}
          data-column="inflow"
          data-wide
          aria-hidden
        >
          Inflow
        </span>
      ),
    },
    {
      key: "amount",
      numeric: true,
      label: (
        <span className={grid.numeric} data-narrow aria-hidden>
          Amount
        </span>
      ),
    },
    {
      key: "status",
      label: (
        <span
          className={grid.statusCell}
          data-column="status"
          title="Cleared"
          aria-hidden
        >
          <CopyrightIcon size={14} />
        </span>
      ),
    },
  ];
}

// Date, Share and the amounts are as wide as a row shows them, so the text
// columns keep the rest; the editor's date widens over Payee while it's being
// typed.
export function registerLayout(accountColumn: boolean) {
  return {
    wide: accountColumn
      ? `minmax(0, 0.8fr) 3.75rem minmax(0, 1.2fr) ${categoryTrack} 7.5rem minmax(0, 1fr) 5.75rem 5.75rem 16px`
      : `3.75rem minmax(0, 1.3fr) ${categoryTrack} 7.5rem minmax(0, 1fr) 5.75rem 5.75rem 16px`,
    // Without Memo, which the editor stacks under the row's fields.
    medium: accountColumn
      ? `minmax(0, 0.8fr) 3.75rem minmax(0, 1.2fr) ${categoryTrack} 7.5rem 5.75rem 5.75rem 16px`
      : `3.75rem minmax(0, 1.3fr) ${categoryTrack} 7.5rem 5.75rem 5.75rem 16px`,
    narrow: `minmax(0, 1.2fr) ${categoryTrack} auto 16px`,
    compact: "minmax(0, 1fr) auto 16px",
  };
}

export function Empty({
  title,
  icon: Icon = LandmarkIcon,
  done = false,
  action,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  // Nothing is left to do, like every category being funded.
  done?: boolean;
  // The one thing to do next, under the explanation.
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.empty} data-tone={done ? "done" : undefined}>
      <Icon size={18} aria-hidden />
      <div className={styles.emptyBody}>
        <p>
          <strong>{title}</strong>
          {children}
        </p>
        {action && <div>{action}</div>}
      </div>
    </div>
  );
}

export function LoansView({
  selectedId,
  onSelect,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const { loans } = useShellData();
  if (!loans.length) {
    return (
      <Empty title="No loans yet.">
        Loans you add in Caishen show their payoff here.
      </Empty>
    );
  }
  return (
    <div
      className={styles.list}
      role="group"
      aria-label="Loans"
      onKeyDown={moveSelection}
    >
      <div
        className={`${styles.loanColumns} ${styles.columnHeader}`}
        aria-hidden
      >
        <span>Loan</span>
        <span data-optional>Rate</span>
        <span data-optional>Payoff</span>
        <span className={styles.numeric}>Balance</span>
      </div>
      {loans.map((loan) => (
        <button
          type="button"
          key={loan.id}
          data-row
          className={`${styles.loanColumns} ${styles.row}`}
          aria-current={selectedId === loan.id ? "true" : undefined}
          onClick={() => onSelect(loan.id)}
        >
          <span className={styles.truncate}>{loan.name}</span>
          <span className={styles.muted} data-optional>
            {loan.rate ?? "No rate"}
          </span>
          <span className={styles.muted} data-optional>
            {loan.payoff}
          </span>
          <span className={styles.numeric}>{money(-loan.balance)}</span>
        </button>
      ))}
    </div>
  );
}
