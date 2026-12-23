import { type Check, list, nullable, object, str } from "../checks.ts";

export interface Page<T> {
  readonly items: T[];
  readonly next_cursor: string | null;
}

/** A page of records: the records, and the cursor of the next page. */
export function page<T>(item: Check<T>): Check<Page<T>> {
  return object<Page<T>>({ items: list(item), next_cursor: nullable(str) });
}
