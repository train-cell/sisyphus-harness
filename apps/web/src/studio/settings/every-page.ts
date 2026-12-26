/** A list that the page needs whole: every page of it is read, one after the other, until the last one is there. */

import { useEffect } from "react";
import { useList } from "../../api/read.ts";

export function useEveryPage<Item>(path: string | null) {
  const list = useList<Item>(path);
  const { isMore, isReadingMore, more } = list;
  useEffect(() => {
    if (isMore && !isReadingMore) more();
  }, [isMore, isReadingMore, more]);
  return list;
}
