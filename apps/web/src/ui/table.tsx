/** A table with a name. On a narrow window it scrolls inside of its own box, and the page itself never does. */
import type { ReactNode } from "react";
import { Box } from "./parts.tsx";

export interface Column<Row> {
  readonly name: string;
  readonly show: (row: Row) => ReactNode;
  /** Numbers stand at the end of their column, so that they can be compared. */
  readonly isNumber?: boolean;
  /** What the row is about. Whoever hears the page hears it before each cell of the row. */
  readonly isName?: boolean;
}

export function Table<Row>({
  caption,
  columns,
  rows,
  keyOf,
}: {
  caption: string;
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  keyOf: (row: Row) => string;
}) {
  const side = (isNumber = false) =>
    isNumber ? "text-end tabular-nums whitespace-nowrap" : "text-start";
  return (
    // A word stays whole here: a column that has no room for it makes the box scroll.
    <Box label={caption} className="rounded-md border border-subtle wrap-break-word">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-elevated text-secondary">
          <tr>
            {columns.map(({ name, isNumber }) => (
              <th
                key={name}
                scope="col"
                className={`px-3 py-2 font-medium whitespace-nowrap ${side(isNumber)}`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={keyOf(row)} className="border-t border-subtle align-top">
              {columns.map(({ name, show, isNumber, isName }) =>
                isName ? (
                  <th key={name} scope="row" className={`px-3 py-2 font-normal ${side(isNumber)}`}>
                    {show(row)}
                  </th>
                ) : (
                  <td key={name} className={`px-3 py-2 ${side(isNumber)}`}>
                    {show(row)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </Box>
  );
}
