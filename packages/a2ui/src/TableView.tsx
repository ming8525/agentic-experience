/** The browser half of `table.ts`: a table whose rows may be clicked, by pointer or keyboard. */

import { createComponentImplementation } from "@a2ui/react";

import { cellText, clickRow, tableApi, type TableColumn } from "./table.js";

export const table = createComponentImplementation(tableApi, ({ props, context }) => {
  const rows = Array.isArray(props.rows) ? props.rows as Record<string, unknown>[] : [];
  const columns = props.columns as readonly TableColumn[];
  const clickable = props.action !== undefined;
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  return (
    <div className="a2ui-table-scroll">
      <table className="a2ui-table" data-clickable={clickable || undefined}>
        <thead>
          <tr>{columns.map((column) => <th key={column.key} scope="col" data-align={column.align}>{column.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={index}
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
              {columns.map((column) => <td key={column.key} data-align={column.align}>{cellText(row[column.key], column, locale)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});
