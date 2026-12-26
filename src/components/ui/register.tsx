"use client";

import {
  defaultRangeExtractor,
  measureElement,
  useVirtualizer,
} from "@tanstack/react-virtual";
import { ChevronDownIcon } from "lucide-react";
import {
  Fragment,
  cloneElement,
  isValidElement,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { moveSelection } from "./move-selection";
import { RowCheckbox } from "./row-checkbox";
import { SelectAll } from "./select-all";
import { useRowSelection } from "./use-row-selection";
import selectionStyles from "./row-selection.module.css";
import styles from "./register.module.css";

type Attributes = Record<`data-${string}`, string | boolean | undefined>;

export type RegisterColumn = {
  key: string;
  // An element supplies its own header cell, including responsive alternatives.
  label: ReactNode;
  optional?: boolean;
  // Shown only with room to spare: hidden under the medium width, before
  // optional columns go at the narrow one.
  roomy?: boolean;
  numeric?: boolean;
};

export type RegisterCells = {
  label: string;
  content: ReactNode;
  // What the row is waiting on, like "Needs review". The Register marks it
  // with the review dot in the gutter and reads it before the row's cells.
  review?: string;
  controls?: ReactNode;
  openColumns?: readonly string[];
  attributes?: Attributes & { title?: string; "aria-expanded"?: boolean };
};

export type RegisterSection<Row> = {
  key: string;
  label: ReactNode;
  "aria-label"?: string;
  rows: readonly Row[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export type RegisterProps<Row extends { id: string }> = Attributes & {
  columns: readonly RegisterColumn[];
  rows: readonly Row[];
  cells: (row: Row) => RegisterCells;
  // Omitted when the register never checks rows: no checkboxes, no Select
  // all, and no checked styling.
  checkable?: (row: Row) => boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  checked: readonly string[];
  onCheck: (ids: string[], value: boolean) => void;
  onOpen: (row: Row, column?: string) => void;
  editingId?: string | null;
  renderEditor?: (row: Row | undefined) => ReactNode;
  sections?: readonly RegisterSection<Row>[];
  empty?: ReactNode;
  noMatch?: ReactNode;
  actionBar?: ReactNode;
  "aria-label"?: string;
  ref?: Ref<HTMLDivElement>;
  layout?: {
    wide: string;
    medium?: string;
    narrow?: string;
    compact?: string;
  };
};

// Past this many rows, like YNAB's register, only the rows near the viewport
// are in the page. Spacers stand in for the rest, so the scrollbar still spans
// the whole history.
const WINDOWED_AFTER = 200;
// --size-row-lg, taken for a row until it is measured.
const ROW_HEIGHT = 44;

// Grid tracks include the empty part of right-aligned cells and the gaps
// between fields. Only the caller knows which columns it can open.
function columnAt(
  row: HTMLElement,
  x: number,
  openColumns?: readonly string[],
) {
  const style = getComputedStyle(row);
  const tracks = style.gridTemplateColumns.split(" ").map(parseFloat);
  const gap = parseFloat(style.columnGap);
  let left =
    row.getBoundingClientRect().left +
    parseFloat(style.borderLeftWidth) +
    parseFloat(style.paddingLeft);
  const children = [...row.children].filter(
    (cell): cell is HTMLElement =>
      cell instanceof HTMLElement && !("reviewDot" in cell.dataset),
  );
  const measured = children.filter((cell) => cell.getClientRects().length > 0);
  const cells = measured.length ? measured : children;
  let nearest: { column: string; distance: number } | undefined;
  cells.forEach((cell, index) => {
    const right = left + (tracks[index] ?? 0);
    const column = cell.dataset.column;
    if (column && (!openColumns || openColumns.includes(column))) {
      const distance = x < left ? left - x : x > right ? x - right : 0;
      if (!nearest || distance < nearest.distance)
        nearest = { column, distance };
    }
    left = right + gap;
  });
  return nearest?.column;
}

export function Register<Row extends { id: string }>({
  columns,
  rows,
  cells,
  checkable,
  selectedId,
  onSelect,
  checked,
  onCheck,
  onOpen,
  editingId,
  renderEditor,
  sections = [],
  empty,
  noMatch,
  actionBar,
  "aria-label": label = "Register",
  ref,
  layout,
  ...attributes
}: RegisterProps<Row>) {
  const grouped = new Set(
    sections.flatMap((section) => section.rows.map((row) => row.id)),
  );
  const ordinary = rows.filter((row) => !grouped.has(row.id));
  const visible = [
    ...sections.flatMap((section) => (section.open ? section.rows : [])),
    ...ordinary,
  ];
  const selectable = checkable ? visible.filter(checkable) : [];
  const selection = useRowSelection(checked);
  const selected = checked.length
    ? selectable.filter((row) => selection.isChecked(row.id))
    : [];
  const root = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => root.current!);
  const windowed = ordinary.length > WINDOWED_AFTER;
  // Where the windowed rows begin in the scrolling panel, which also holds
  // the header, the pending group, and anything above the register.
  const rowsStart = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const start = rowsStart.current;
    const panel = start?.closest("main");
    if (!start || !panel) return;
    const margin =
      start.getBoundingClientRect().top -
      panel.getBoundingClientRect().top +
      panel.scrollTop;
    if (Math.abs(margin - scrollMargin) > 1) setScrollMargin(margin);
    // The rows start lower as the pending group opens or an editor docks.
  }, [scrollMargin, rows, sections, editingId]);
  const windowRows = useVirtualizer({
    enabled: windowed,
    count: windowed ? ordinary.length : 0,
    getScrollElement: () => root.current?.closest("main") ?? null,
    getItemKey: (index) => ordinary[index]?.id ?? index,
    estimateSize: () => ROW_HEIGHT,
    // A row that hasn't laid out yet keeps the estimate.
    measureElement: (element, entry, instance) =>
      measureElement(element, entry, instance) || ROW_HEIGHT,
    overscan: 12,
    scrollMargin,
    // The selected row keeps focus and the edited row keeps its draft, so
    // both stay in the page wherever the window has scrolled.
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      for (const id of [selectedId, editingId]) {
        const index = id ? ordinary.findIndex((row) => row.id === id) : -1;
        if (index >= 0 && !indexes.includes(index)) indexes.push(index);
      }
      return indexes.sort((a, b) => a - b);
    },
  });
  const previousEditing = useRef(editingId);
  useEffect(() => {
    const id = previousEditing.current;
    previousEditing.current = editingId;
    if (id && !editingId && document.activeElement === document.body)
      root.current
        ?.querySelector<HTMLButtonElement>(
          `[data-register-row="${CSS.escape(id)}"]`,
        )
        ?.focus({ preventScroll: true });
  }, [editingId]);
  // A windowed register has no rows in the page until it knows its scrolling
  // panel, so a row selected from the address, a jump, shows up a render
  // later. That one scrolls to the middle, as a jump does.
  const waitingFor = useRef<string | null>(null);
  const selectedIndex =
    windowed && selectedId
      ? ordinary.findIndex((row) => row.id === selectedId)
      : -1;
  const selectedInWindow = windowRows
    .getVirtualItems()
    .some((item) => item.index === selectedIndex);
  useEffect(() => {
    if (!selectedId) return;
    const row = root.current?.querySelector<HTMLButtonElement>(
      `[data-register-row="${CSS.escape(selectedId)}"]`,
    );
    if (!row) {
      waitingFor.current = selectedId;
      return;
    }
    row.scrollIntoView({
      block: waitingFor.current === selectedId ? "center" : "nearest",
    });
    waitingFor.current = null;
    row.focus({ preventScroll: true });
  }, [selectedId, selectedInWindow]);
  const anchor = useRef<string | null>(null);
  const checkTo = (id: string) => {
    const order = selectable.map((row) => row.id);
    const from = order.indexOf(anchor.current ?? selectedId ?? "");
    const to = order.indexOf(id);
    onCheck(
      from < 0 ? [id] : order.slice(Math.min(from, to), Math.max(from, to) + 1),
      !selection.isChecked(id),
    );
    anchor.current = id;
  };
  const renderRow = (row: Row, index?: number) => {
    if (editingId === row.id)
      return <Fragment key={row.id}>{renderEditor?.(row)}</Fragment>;
    const cell = cells(row);
    const canCheck = checkable?.(row) ?? false;
    const isChecked = canCheck && selection.isChecked(row.id);
    return (
      <div
        key={row.id}
        ref={index === undefined ? undefined : windowRows.measureElement}
        data-index={index}
        className={`${styles.rowWrap} ${checkable ? selectionStyles.row : ""}`}
        {...(checkable ? selection.rowProps(row.id) : {})}
        onMouseDown={(event) => {
          if ((canCheck && event.shiftKey) || event.detail > 1)
            event.preventDefault();
        }}
      >
        {canCheck && (
          <RowCheckbox
            label={`Select ${cell.label}`}
            state={isChecked}
            onShiftClick={() => checkTo(row.id)}
            onChange={() => {
              anchor.current = row.id;
              onCheck([row.id], !isChecked);
            }}
          />
        )}
        <button
          {...cell.attributes}
          type="button"
          data-row
          data-register-row={row.id}
          data-id={canCheck ? row.id : undefined}
          className={`${styles.columns} ${styles.row}`}
          aria-current={selectedId === row.id ? "true" : undefined}
          onClick={(event) => {
            if (canCheck && event.shiftKey) {
              checkTo(row.id);
              return;
            }
            if (event.detail > 0 && window.getSelection()?.toString()) return;
            anchor.current = row.id;
            if (selectedId === row.id && event.detail > 0) {
              const clicked =
                event.target instanceof Element
                  ? event.target.closest<HTMLElement>("[data-column]")?.dataset
                      .column
                  : undefined;
              onOpen(
                row,
                clicked &&
                  (!cell.openColumns || cell.openColumns.includes(clicked))
                  ? clicked
                  : columnAt(
                      event.currentTarget,
                      event.clientX,
                      cell.openColumns,
                    ),
              );
              return;
            }
            if (selectedId !== row.id) onSelect(row.id);
          }}
        >
          {cell.review && (
            <span className={styles.reviewDot} data-review-dot>
              <span className="sr-only">{cell.review}</span>
            </span>
          )}
          {cell.content}
        </button>
        {cell.controls}
      </div>
    );
  };
  // Spacers hold the place of the rows outside the window, before, between,
  // and after the ones in the page.
  const renderWindow = () => {
    const items = windowRows.getVirtualItems();
    const spacer = (key: string, height: number) =>
      height > 0 && <div key={key} aria-hidden style={{ height }} />;
    let end = scrollMargin;
    return (
      <>
        <div ref={rowsStart} className={styles.windowStart} aria-hidden />
        {items.map((item) => {
          const gap = spacer(`gap-${item.key}`, item.start - end);
          end = item.end;
          return (
            <Fragment key={item.key}>
              {gap}
              {renderRow(ordinary[item.index]!, item.index)}
            </Fragment>
          );
        })}
        {spacer("end", scrollMargin + windowRows.getTotalSize() - end)}
      </>
    );
  };
  const docked = Boolean(
    editingId && !rows.some((row) => row.id === editingId),
  );
  if (!rows.length && !docked) return noMatch ?? empty;
  return (
    <div
      {...attributes}
      ref={root}
      className={`${styles.list} ${styles.register} ${selectionStyles.list}`}
      style={
        {
          "--columns-wide":
            layout?.wide ??
            columns
              .map((column) => (column.numeric ? "6.5rem" : "minmax(0, 1fr)"))
              .join(" "),
          "--columns-medium":
            layout?.medium ??
            (layout
              ? undefined
              : columns
                  .filter((column) => !column.roomy)
                  .map((column) =>
                    column.numeric ? "6.5rem" : "minmax(0, 1fr)",
                  )
                  .join(" ")),
          "--columns-narrow":
            layout?.narrow ??
            (layout
              ? undefined
              : columns
                  .filter((column) => !column.optional && !column.roomy)
                  .map((column) =>
                    column.numeric ? "6.5rem" : "minmax(0, 1fr)",
                  )
                  .join(" ")),
          "--columns-compact": layout?.compact,
        } as CSSProperties
      }
      {...selection.listProps}
      role="group"
      aria-label={label}
      data-selecting={selected.length > 0 || undefined}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          !(event.target instanceof HTMLElement) ||
          event.target.closest(
            'input, textarea, select, [contenteditable="true"], form, [role="dialog"], [role="menu"]',
          )
        )
          return;
        if (event.key === "e" && !editingId) {
          const row = visible.find((row) => row.id === selectedId);
          if (row) {
            event.preventDefault();
            event.stopPropagation();
            onOpen(row);
          }
          return;
        }
        if (!event.target.matches("[data-register-row]")) return;
        const id = event.target.dataset.id;
        if (event.key === "x" && id) {
          event.preventDefault();
          anchor.current = id;
          onCheck([id], !selection.isChecked(id));
          return;
        }
        if (
          windowed &&
          (event.key === "ArrowDown" || event.key === "ArrowUp")
        ) {
          // The next row may be outside the window, so move by the rows
          // themselves; selecting it brings it into the page and view.
          event.preventDefault();
          const focused = event.target.dataset.registerRow;
          const order = visible.filter((row) => row.id !== editingId);
          const at = order.findIndex((row) => row.id === focused);
          const next =
            order[
              at === -1
                ? 0
                : Math.min(
                    order.length - 1,
                    Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)),
                  )
            ];
          if (!next) return;
          // Already selected: only focus moves, as it does to any row.
          if (next.id === selectedId)
            root.current
              ?.querySelector<HTMLButtonElement>(
                `[data-register-row="${CSS.escape(next.id)}"]`,
              )
              ?.focus();
          else {
            anchor.current = next.id;
            onSelect(next.id);
          }
          return;
        }
        moveSelection(event);
      }}
    >
      <div className={`${styles.columns} ${styles.columnHeader}`}>
        <SelectAll selection={{ selectable, selected }} onCheck={onCheck} />
        {columns.map((column) => (
          <Fragment key={column.key}>
            {isValidElement<
              Attributes & { className?: string; "aria-hidden"?: boolean }
            >(column.label) && column.label.type !== Fragment ? (
              cloneElement(column.label, {
                "data-column": column.key,
                "data-optional": column.optional ? true : undefined,
                "data-roomy": column.roomy ? true : undefined,
                "aria-hidden": true,
                className:
                  [
                    column.label.props.className,
                    column.numeric ? styles.numeric : undefined,
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined,
              })
            ) : (
              <span
                data-column={column.key}
                data-optional={column.optional ? true : undefined}
                data-roomy={column.roomy ? true : undefined}
                className={column.numeric ? styles.numeric : undefined}
                aria-hidden
              >
                {column.label}
              </span>
            )}
          </Fragment>
        ))}
      </div>
      {docked && (
        <div className={styles.editorDock}>{renderEditor?.(undefined)}</div>
      )}
      {sections
        .filter((section) => section.rows.length > 0)
        .map((section) => (
          <div
            key={section.key}
            role="group"
            aria-label={section["aria-label"]}
            className={styles.pendingGroup}
          >
            <button
              type="button"
              className={`${styles.dayRow} ${styles.groupRow} ${styles.pendingHeader}`}
              aria-expanded={section.open}
              onClick={() => section.onOpenChange(!section.open)}
            >
              <ChevronDownIcon
                size={12}
                strokeWidth={2.5}
                className={styles.groupCaret}
                aria-hidden
              />
              <span>{section.label}</span>
              <span className={styles.groupCount}>{section.rows.length}</span>
            </button>
            {section.rows
              .filter((row) => section.open || row.id === editingId)
              .map((row) => renderRow(row))}
          </div>
        ))}
      {windowed ? renderWindow() : ordinary.map((row) => renderRow(row))}
      {actionBar}
    </div>
  );
}
