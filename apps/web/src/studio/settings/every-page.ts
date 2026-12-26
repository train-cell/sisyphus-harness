/** A list that the page needs whole: every page of it is read, one after the other, until the last one is there. */

import { useEffect } from "react";
import { useList } from "../../api/read.ts";

/** `isWhole` is false while pages are missing. A page that fails ends the reading, and nothing asks again until the person does. */
export function useEveryPage<Item>(path: string | null) {
  const list = useList<Item>(path);
  const { data, error, isMore, isReadingMore, more } = list;
  const hasFailed = error !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `more` is another function at each drawing, and asks for the same page
  useEffect(() => {
    if (isMore && !isReadingMore && !hasFailed) more();
  }, [isMore, isReadingMore, hasFailed]);
  return { ...list, isWhole: data !== undefined && !isMore && !hasFailed };
}
