/**
 * The browser half of `table.ts`: a table whose rows may be clicked, by pointer
 * or keyboard, and whose selected rows are marked and scrolled into view. It
 * fits its region's width: a header wraps between words, a column of numbers
 * keeps them whole, and the other columns share what is left, a cell never
 * broken inside a word but cut with "…", whole on hover; only what fits no
 * other way scrolls sideways. A column's bars are a cell of their own before its numbers, under one heading.
 * A heading sorts the rows, each marked as one that does; a cell is drawn in its column's tone for its row, one with no
 * value in none.
 * It scrolls under its header; in a region it fills (`fill.ts`), within the
 * height that region has left.
 */

import { createComponentImplementation } from "@a2ui/react";
import type { ComponentContext } from "@a2ui/web_core/v1_0";
import { Fragment, useEffect, useReducer, useRef, useState } from "react";

import { Bar } from "./Bar.js";
import { filledHeight, watchFill } from "./fill.js";
import { columnFormat } from "./field-text.js";
import { LinkedText } from "./LinkView.js";
import { barFull, boundPath, cellText, clickRow, emptyCell, selectedRows, sortedOrder, tableApi, type SortDirection, type TableColumn } from "./table.js";
import { toneOf } from "./tone.js";

/** A cell cut short with "…" shows its whole value on hover; one shown whole needs no tip. */
function titleIfCut(event: { readonly currentTarget: HTMLElement }) {
  const cell = event.currentTarget;
  if (cell.scrollWidth > cell.clientWidth) cell.title = cell.textContent ?? "";
  else cell.removeAttribute("title");
}

/** The columns holding numbers alone, which keep their width: the others give way. A coded column is drawn as words. */
function numberColumns(columns: readonly TableColumn[], rows: readonly Record<string, unknown>[], formats: unknown): Set<string> {
  return new Set(columns.filter((column) => !columnFormat(formats, column.key)?.codes && rows.some((row) => typeof row[column.key] === "number")
    && rows.every((row) => row[column.key] === null || row[column.key] === undefined || typeof row[column.key] === "number")).map((column) => column.key));
}

/** The least height a table filling a region scrolls within: its header and a few rows. */
const MIN_FILL_HEIGHT = 120;

/** A value given for each row, not written: `arcade(...)` or a binding. */
const perRow = (value: unknown): boolean => value !== null && typeof value === "object";

/**
 * Each column's tone for a row, by their positions: one given for each row is resolved against the row, as a row's
 * action is, and again as the row changes or its expression is compiled; one written is the column's. (The binder
 * resolves one given for each row too, once for the table and against no row; that value is never drawn.)
 */
function useRowTones(context: ComponentContext, columns: readonly TableColumn[], count: number): (index: number, column: number) => unknown {
  const properties = context.componentModel.properties as Record<string, unknown>;
  const given = properties["columns"];
  const rows = boundPath(properties, "rows");
  const subscriptions = useRef<({ readonly value: unknown; unsubscribe(): void } | undefined)[][]>([]);
  const [, changed] = useReducer((tick: number) => tick + 1, 0);
  useEffect(() => {
    const tones = (Array.isArray(given) ? given as { tone?: unknown }[] : []).map((column) => column.tone);
    if (rows === undefined || !tones.some(perRow)) return;
    subscriptions.current = Array.from({ length: count }, (_, index) => {
      const row = context.dataContext.nested(`${rows}/${index}`, index);
      return tones.map((tone) => (perRow(tone) ? row.subscribeDynamicValue(tone, changed) : undefined));
    });
    changed();
    return () => {
      subscriptions.current.flat().forEach((subscription) => subscription?.unsubscribe());
      subscriptions.current = [];
    };
  }, [context.dataContext, given, rows, count]);
  return (index, column) => (perRow((given as { tone?: unknown }[] | undefined)?.[column]?.tone)
    ? subscriptions.current[index]?.[column]?.value
    : columns[column]?.tone);
}

/** The next order a click on a heading sorts by: up, down, then back to the rows' own. */
function nextSort(sort: { key: string; direction: SortDirection } | undefined, key: string): { key: string; direction: SortDirection } | undefined {
  if (sort?.key !== key) return { key, direction: "ascending" };
  return sort.direction === "ascending" ? { key, direction: "descending" } : undefined;
}

/** A heading's words and its mark, which way it sorts or both ways faintly where it does not yet, kept on its last word's line. */
function SortLabel({ label, direction }: { readonly label: string; readonly direction?: SortDirection }) {
  const at = label.trimEnd().lastIndexOf(" ") + 1;
  return (
    <>
      {label.slice(0, at)}
      <span className="a2ui-table-sort-last">
        {label.slice(at)}
        <svg className="a2ui-table-sort-mark" data-sorted={direction !== undefined || undefined} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
          {direction !== "descending" && <path d="M6 1.5 9.5 5h-7z" />}
          {direction !== "ascending" && <path d="M6 10.5 2.5 7h7z" />}
        </svg>
      </span>
    </>
  );
}

export const table = createComponentImplementation(tableApi, ({ props, context }) => {
  const rows = Array.isArray(props.rows) ? props.rows as Record<string, unknown>[] : [];
  const columns = props.columns as readonly TableColumn[];
  const clickable = props.action !== undefined;
  const numbers = numberColumns(columns, rows, props.formats);
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  // What each column's full bar stands for; none where it draws none, as a coded column does not.
  const fulls = columns.map((column) => (column.bar && !columnFormat(props.formats, column.key)?.codes ? barFull(rows, column.key) : undefined));
  const toneAt = useRowTones(context, columns, rows.length);
  const [sort, setSort] = useState<{ key: string; direction: SortDirection }>();
  const sorted = sort && columns.find((column) => column.key === sort.key);
  const sortFormat = sorted && columnFormat(props.formats, sorted.key);
  const order = sorted
    ? sortedOrder(rows, sorted.key, sort.direction, (row) => cellText(row[sorted.key], sorted, locale, sortFormat), locale, sortFormat?.codes !== undefined)
    : rows.map((_, index) => index);
  const selected = selectedRows(props.selected);
  // The rows as drawn, for the scroll below, which a sort alone does not run.
  const drawn = useRef(order);
  drawn.current = order;
  const body = useRef<HTMLTableSectionElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    return watchFill(element, () => {
      const height = filledHeight(element, element.getBoundingClientRect().height, MIN_FILL_HEIGHT);
      element.style.maxHeight = height === undefined ? "" : `${height}px`;
    });
  }, []);
  // A selection made elsewhere, on the map, is brought into sight: its first row as drawn, which may be sorted.
  const selection = [...selected].join(" ");
  useEffect(() => {
    const first = drawn.current.findIndex((index) => selected.has(index));
    if (first >= 0) body.current?.rows[first]?.scrollIntoView({ block: "nearest" });
  }, [selection]);
  return (
    <div className="a2ui-table-scroll" ref={scroll}>
      <table className="a2ui-table" data-clickable={clickable || undefined}>
        <thead>
          <tr>
            {columns.map((column, at) => {
              const direction = sort?.key === column.key ? sort.direction : undefined;
              return (
                <th key={column.key} scope="col" colSpan={fulls[at] === undefined ? undefined : 2} data-align={column.align} data-number={numbers.has(column.key) || undefined} aria-sort={direction ?? "none"}>
                  <button type="button" className="a2ui-table-sort" onClick={() => setSort(nextSort(sort, column.key))}>
                    <SortLabel label={column.label} {...direction ? { direction } : {}} />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody ref={body}>
          {order.map((index) => (
            <tr
              key={index}
              {...(selected.has(index) ? { "data-selected": true, "aria-current": true } : {})}
              {...(clickable ? {
                tabIndex: 0,
                onClick: () => void clickRow(context, index),
                onKeyDown: (event: { key: string; preventDefault(): void }) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  void clickRow(context, index);
                },
              } : {})}
            >
              {columns.map((column, at) => {
                const value = rows[index]![column.key];
                // A cell with no value has no tone, whatever its row's expression gives.
                const tone = `a2ui-tone-${emptyCell(value) ? "neutral" : toneOf(toneAt(index, at))}`;
                const cell = <td key={column.key} className={tone} data-align={column.align} data-number={numbers.has(column.key) || undefined}><span className="a2ui-cell" onPointerEnter={titleIfCut}><LinkedText text={cellText(value, column, locale, columnFormat(props.formats, column.key))} /></span></td>;
                const full = fulls[at];
                if (full === undefined) return cell;
                return <Fragment key={column.key}><td className={`a2ui-bar-cell ${tone}`}><Bar share={typeof value === "number" && Number.isFinite(value) ? value / full : 0} /></td>{cell}</Fragment>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});
