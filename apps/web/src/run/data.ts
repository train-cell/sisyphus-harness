/** What the view of a run asks its server for. Each answer is kept under its run and the place in the record that it belongs to. */
import type { BlobPart, DiffView, OrderView, RunView } from "@harness/bff/wire";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useReducer, useState } from "react";
import { get, LONG_MS } from "../api/client.ts";
import { isFinal, useOver } from "../api/session.ts";
import { follow, type Line } from "./stream.ts";
import { NOTHING, reduce, type Timeline } from "./timeline.ts";

/** While somebody is asked, the page looks again and again: an answer can also come from a terminal, or the question gets too old. */
const LOOK_AGAIN_MS = 3_000;
/** A program that is gone writes nothing into the record, so nothing tells the page to look. */
const LOOK_FOR_PROGRAM_MS = 10_000;

export function useRunView(runId: string, record: number) {
  const found = useQuery({
    queryKey: ["run", runId, record],
    queryFn: ({ signal }) => get<RunView>(`/runs/${runId}`, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state: { data, error } }) =>
      (data?.approvals.questions.length ?? 0) > 0 || (error !== null && !isFinal(error))
        ? LOOK_AGAIN_MS
        : data !== undefined && data.run.receipt === undefined
          ? LOOK_FOR_PROGRAM_MS
          : false,
  });
  useOver(found.error);
  return found;
}

/** `files`: the last event after which the files can be different. With another one the page reads them again. */
export function useDiff(run: RunView["run"] | undefined, files: number) {
  const mark = useSettled(files, 400);
  return useQuery({
    queryKey: ["diff", run?.project_id, run?.run_id, mark],
    queryFn: ({ signal }) =>
      get<DiffView>(`/files/diff?run=${run?.run_id}`, { signal, within: LONG_MS }),
    enabled: run !== undefined,
    placeholderData: keepPreviousData,
  });
}

/**
 * In which order a person reads these files. It is asked once for the same files, because it can make the index of a whole project, and a run that
 * works writes the same file again and again.
 */
export function useOrder(runId: string, paths: readonly string[], isWanted: boolean) {
  return useQuery({
    queryKey: ["order", runId, ...paths],
    queryFn: ({ signal }) =>
      get<OrderView>(`/files/order?run=${encodeURIComponent(runId)}`, { signal, within: LONG_MS }),
    enabled: isWanted && paths.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** A value that has stopped to change for a moment. */
function useSettled(value: number, ms: number): number {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export interface Content {
  readonly text: string;
  readonly shown: number;
  readonly total: number;
  readonly isRedacted: boolean;
}

const HANDLE = /^evidence:\/\/([0-9a-f]{64})$/;

/** Content that the record keeps by its digest. It never changes, so it is asked for once, and only when somebody wants to see it. */
export function useContent(runId: string, handle: string | null, isWanted: boolean) {
  const sha256 = HANDLE.exec(handle ?? "")?.[1];
  return useQuery({
    queryKey: ["content", runId, sha256],
    queryFn: async ({ signal }): Promise<Content> => {
      const part = await get<BlobPart>(`/blobs/${sha256}?run=${encodeURIComponent(runId)}`, {
        signal,
      });
      const bytes = Uint8Array.from(atob(part.data_base64), (sign) => sign.charCodeAt(0));
      return {
        text: new TextDecoder().decode(bytes),
        ...{ shown: bytes.length, total: part.total, isRedacted: part.redacted },
      };
    },
    enabled: isWanted && sha256 !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The words of a message as the record keeps it: JSON with parts of text and of other things. */
export function wordsIn(message: string): string {
  try {
    const { content } = JSON.parse(message) as { content?: unknown };
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return message;
    return content
      .flatMap((part: { type?: unknown; text?: unknown }) =>
        part?.type === "text" && typeof part.text === "string" ? [part.text] : [],
      )
      .join("\n");
  } catch {
    // intentionally ignored: a message that was cut off is no JSON, and then its beginning is shown as it is
    return message;
  }
}

/**
 * The digest of the picture that a call of the browser has kept, or null. The line that names it is made by the harness, and what a page says
 * stands inside of the texts of that line.
 */
export function pictureIn(words: string): string | null {
  const line = words.split("\n").find((one) => one.startsWith("{"));
  try {
    const { picture } = JSON.parse(line ?? "null") ?? {};
    return HANDLE.exec(typeof picture === "string" ? picture : "")?.[1] ?? null;
  } catch {
    // intentionally ignored: an answer in another form names no picture, and it is shown as text
    return null;
  }
}

export interface Followed {
  readonly timeline: Timeline;
  readonly line: Line | "failed";
  readonly error: unknown;
  /** What the page may ask for by this place in the record. While old events come in it stays where it was. */
  readonly record: number;
  readonly files: number;
  readonly readAgain: () => void;
}

/** Follows a run from its first event. */
export function useFollowed(runId: string): Followed {
  const [timeline, take] = useReducer(
    (before: Timeline, batch: Parameters<typeof reduce>[1] | null) =>
      batch === null ? NOTHING : reduce(before, batch),
    NOTHING,
  );
  const [line, setLine] = useState<Followed["line"]>("opening");
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another round reads everything again
  useEffect(() => {
    take(null);
    setLine("opening");
    setError(null);
    return follow(runId, 0, {
      messages: take,
      line: setLine,
      failed: (why) => {
        setError(why);
        setLine("failed");
      },
    });
  }, [runId, round]);
  useOver(error);
  const isNow = line === "live" || line === "ended";
  const [marks, setMarks] = useState({ record: 0, files: 0 });
  if (isNow && (marks.record !== timeline.record || marks.files !== timeline.files))
    setMarks({ record: timeline.record, files: timeline.files });
  return { timeline, line, error, ...marks, readAgain: () => setRound(round + 1) };
}
