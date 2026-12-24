/** What the page asks its server for. Each answer is kept under its project, its run and the place in the record that it belongs to. */
import type { BlobPart, DiffView, OpenApprovals, RunView, SessionView } from "@harness/bff/wire";
import { keepPreviousData, QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useReducer, useState } from "react";
import { ApiFailed, get, isSignedOut, LONG_MS, token } from "./api.ts";
import { follow, type Line } from "./stream.ts";
import { NOTHING, reduce, type Timeline } from "./timeline.ts";

const TRIES = 3;
const isFinal = (error: unknown): boolean => error instanceof ApiFailed && error.retry === "never";

export function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // What can be tried again is tried again. A refusal stays one.
        retry: (count, error) => count < TRIES && !isFinal(error),
        retryDelay: (count) => 300 * 2 ** count,
        refetchOnWindowFocus: true,
        staleTime: 1_000,
      },
    },
  });
}

const SESSION = ["session"];

/** The session, null when nobody has signed in, or undefined while the page asks. */
export function useSession() {
  return useQuery({
    queryKey: SESSION,
    queryFn: async ({ signal }): Promise<SessionView | null> => {
      // Without the token this window could only look on, and nobody would know why.
      if (token() === "") return null;
      try {
        return await get<SessionView>("/auth/session", { signal });
      } catch (error) {
        if (isSignedOut(error)) return null;
        throw error;
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
}

const Signed = createContext<SessionView | null>(null);
export const SignedIn = Signed.Provider;
export function useSigned(): SessionView {
  const session = useContext(Signed);
  if (session === null) throw new Error("no session");
  return session;
}

/** Puts another session in the place of the old one. Whatever the old one has seen is thrown away with it. */
export function useNewSession(): (session: SessionView | null) => void {
  const client = useQueryClient();
  return useCallback(
    (session) => {
      client.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== SESSION[0] });
      client.setQueryData(SESSION, session);
    },
    [client],
  );
}

/** Looks whether the session is over when an answer says so. */
export function useOver(error: unknown): void {
  const client = useQueryClient();
  const isOver = isSignedOut(error);
  useEffect(() => {
    if (isOver) void client.invalidateQueries({ queryKey: SESSION });
  }, [client, isOver]);
}

/** While somebody is asked, the page looks again and again: an answer can also come from a terminal, or the question gets too old. */
const LOOK_AGAIN_MS = 3_000;

export function useOpenApprovals() {
  const found = useQuery({
    queryKey: ["approvals"],
    queryFn: ({ signal }) => get<OpenApprovals>("/approvals", { signal }),
    refetchInterval: LOOK_AGAIN_MS,
  });
  useOver(found.error);
  return found;
}

export function useRunView(runId: string, record: number) {
  const found = useQuery({
    queryKey: ["run", runId, record],
    queryFn: ({ signal }) => get<RunView>(`/runs/${runId}`, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state: { data, error } }) =>
      (data?.approvals.questions.length ?? 0) > 0 || (error !== null && !isFinal(error))
        ? LOOK_AGAIN_MS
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
      return { text: new TextDecoder().decode(bytes), shown: bytes.length, total: part.total };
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

/** The time, again and again while somebody needs it. */
export function useNow(isOn: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!isOn) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [isOn]);
  return now;
}

const WIDE = "(min-width: 64rem)";
export function useWide(): boolean {
  const [isWide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const query = matchMedia(WIDE);
    const onChange = () => setWide(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return isWide;
}
