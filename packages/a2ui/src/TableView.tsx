/**
 * The browser half of `table.ts`: a table whose rows may be clicked, by pointer
 * or keyboard, and whose selected rows are marked and scrolled into view. It
 * fits its region's width: a header wraps between words, a column of numbers
 * keeps them whole, and the other columns share what is left, a cell never
 * broken inside a word but cut with "…", whole on hover; only what fits no
 * other way scrolls sideways. A column's bars are a cell of their own before its numbers, under one heading.
 * It scrolls under its header; in a region it fills (`fill.ts`), within the
 * height that region has left.
 */

import { createComponentImplementation } from "@a2ui/react";
import { Fragment, useEffect, useRef } from "react";

import { filledHeight, watchFill } from "./fill.js";
import { columnFormat } from "./field-text.js";
import { barFull, cellText, clickRow, selectedRows, tableApi, type TableColumn } from "./table.js";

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

/** A bar as long as `share` of its track, in the theme's colour. */
function Bar({ share }: { readonly share: number }) {
  return (
    <span className="a2ui-bar-track" aria-hidden="true">
      {share > 0 && <span className="a2ui-bar" style={{ width: `${Math.min(share, 1) * 100}%` }} />}
    </span>
  );
}

/** The least height a table filling a region scrolls within: its header and a few rows. */
const MIN_FILL_HEIGHT = 120;

export const table = createComponentImplementation(tableApi, ({ props, context }) => {
  const rows = Array.isArray(props.rows) ? props.rows as Record<string, unknown>[] : [];
  const columns = props.columns as readonly TableColumn[];
  const clickable = props.action !== undefined;
  const numbers = numberColumns(columns, rows, props.formats);
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  // What each column's full bar stands for; none where it draws none, as a coded column does not.
  const fulls = columns.map((column) => (column.bar && !columnFormat(props.formats, column.key)?.codes ? barFull(rows, column.key) : undefined));
  const selected = selectedRows(props.selected);
  const first = Math.min(...selected);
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
  // A selection made elsewhere, on the map, is brought into sight.
  useEffect(() => {
    if (Number.isFinite(first)) body.current?.rows[first]?.scrollIntoView({ block: "nearest" });
  }, [first]);
  return (
    <div className="a2ui-table-scroll" ref={scroll}>
      <table className="a2ui-table" data-clickable={clickable || undefined}>
        <thead>
          <tr>{columns.map((column, at) => <th key={column.key} scope="col" colSpan={fulls[at] === undefined ? undefined : 2} data-align={column.align} data-number={numbers.has(column.key) || undefined}>{column.label}</th>)}</tr>
        </thead>
        <tbody ref={body}>
          {rows.map((row, index) => (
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
                const value = row[column.key];
                const cell = <td key={column.key} data-align={column.align} data-number={numbers.has(column.key) || undefined}><span className="a2ui-cell" onPointerEnter={titleIfCut}>{cellText(value, column, locale, columnFormat(props.formats, column.key))}</span></td>;
                const full = fulls[at];
                if (full === undefined) return cell;
                return <Fragment key={column.key}><td className="a2ui-bar-cell"><Bar share={typeof value === "number" && Number.isFinite(value) ? value / full : 0} /></td>{cell}</Fragment>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});
