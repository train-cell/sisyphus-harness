/** The questions that wait for an answer of the person. */
import type { OpenApprovals } from "@harness/bff/wire";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { get } from "./client.ts";
import { useOver } from "./session.ts";

/** While somebody is asked, the page looks again and again: an answer can also come from a terminal, or the question gets too old. */
const LOOK_AGAIN_MS = 3_000;

const NOBODY: ReadonlySet<string> = new Set();

/** The runs that wait for a yes or a no. In the record such a run still works, but nothing goes on in it before the person has answered. */
export function useAsking(): ReadonlySet<string> {
  const { data } = useOpenApprovals();
  const questions = data?.questions;
  return useMemo(
    () =>
      questions === undefined
        ? NOBODY
        : new Set(questions.flatMap(({ run_id }) => (run_id === undefined ? [] : [run_id]))),
    [questions],
  );
}

export function useOpenApprovals() {
  const found = useQuery({
    queryKey: ["approvals"],
    queryFn: ({ signal }) => get<OpenApprovals>("/approvals", { signal }),
    refetchInterval: LOOK_AGAIN_MS,
  });
  useOver(found.error);
  return found;
}
