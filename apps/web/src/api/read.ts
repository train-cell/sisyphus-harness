/**
 * What the pages read from their server. An answer is kept under its whole address, so two questions never share one, and it is shown while
 * a newer one is on its way. Whoever signs in as somebody else begins with nothing (`useNewSession`).
 */
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback } from "react";
import { get } from "./client.ts";
import { useOver } from "./session.ts";

const READ = "read";

interface Reading {
  /** Reads again after this many milliseconds, while the window is seen. A window that nobody sees asks for nothing. */
  readonly every?: number;
  readonly within?: number;
  /**
   * For an address that costs something to answer (the engine of the terminal is started for it): it is not asked again by the focus of
   * the window, and an answer is kept for a minute. A page that needs it fresh reads it again with its own refetch.
   */
  readonly still?: boolean;
}

/** One answer. Without a path nothing is asked, for a question that needs something first. */
export function useRead<T>(path: string | null, { every, within, still }: Reading = {}) {
  const found = useQuery({
    queryKey: [READ, path],
    queryFn: ({ signal }) =>
      get<T>(path ?? "", { signal, ...(within === undefined ? {} : { within }) }),
    enabled: path !== null,
    refetchInterval: every ?? false,
    ...(still ? { refetchOnWindowFocus: false, staleTime: 60_000 } : {}),
  });
  useOver(found.error);
  return found;
}

/** A page of a list. Most lists call their rows `items`; the list of runs calls them `runs`. */
type ListPage<Item> = {
  readonly next_cursor?: string | null;
  /** The names of the projects of these rows, by their IDs. */
  readonly projects?: Readonly<Record<string, string>>;
} & Partial<Record<"items" | "runs", readonly Item[]>>;

/**
 * A list that comes in pages. `more` reads the next one, and `isMore` says whether there is one. `Beside` is what an answer has next to its
 * rows, for whoever needs that as well: `pages` are the answers as they came.
 */
export function useList<Item, Beside = object>(
  path: string | null,
  rows: "items" | "runs" = "items",
) {
  const found = useInfiniteQuery({
    queryKey: [READ, path, "pages"],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => {
      const cursor = pageParam === null ? "" : `cursor=${encodeURIComponent(pageParam)}`;
      const address = path ?? "";
      const joint = cursor === "" ? "" : address.includes("?") ? "&" : "?";
      return get<ListPage<Item> & Beside>(`${address}${joint}${cursor}`, { signal });
    },
    getNextPageParam: (last) => last.next_cursor ?? null,
    enabled: path !== null,
    placeholderData: keepPreviousData,
  });
  useOver(found.error);
  return {
    data: found.data?.pages.flatMap((page) => page[rows] ?? []),
    pages: found.data?.pages,
    projects: Object.assign(
      {},
      ...(found.data?.pages ?? []).map(({ projects }) => projects),
    ) as Readonly<Record<string, string>>,
    error: found.error,
    refetch: found.refetch,
    isOld: found.isPlaceholderData,
    isMore: found.hasNextPage,
    isReadingMore: found.isFetchingNextPage,
    more: () => void found.fetchNextPage(),
  };
}

/** Asks again for everything whose address begins with one of these. It ends when the new answers are there. */
export function useReadAgain(): (paths: readonly string[]) => Promise<void> {
  const client = useQueryClient();
  return useCallback(
    (paths) =>
      client.invalidateQueries({
        predicate: ({ queryKey: [kind, path] }) =>
          kind === READ && typeof path === "string" && paths.some((one) => path.startsWith(one)),
      }),
    [client],
  );
}
