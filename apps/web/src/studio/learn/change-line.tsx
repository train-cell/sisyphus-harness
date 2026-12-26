/**
 * How a change of the harness stands in one line, on every page of "Learn": its state, what it does, which kind it is, how large it is, who
 * wrote it and when. Everything that a model wrote is shown as text.
 */

import { type AnyChange, isDamaged, isLesson, standingOf } from "@harness/bff/wire";
import { idOf, shortChange, whatOf } from "@harness/cli/history/about";
import type { ContractTypes } from "@harness/protocol";
import type { ReactNode } from "react";
import { useList, useRead } from "../../api/read.ts";
import { changePath, linkTo } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import type { Sign } from "../../ui/icons.tsx";
import { Button, State, type Tone } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useReviewWords } from "../review/words.ts";
import { useChangeWords } from "./change-words.ts";
import { useLearnWords } from "./words.ts";

type Status = ContractTypes["CandidateStatus"];

/** The sign and the color of a state. Its words are the ones of the terminal. A no and "not decided" are answers, and nothing has failed. */
const SIGNS: Readonly<Record<Status, readonly [Sign, Tone]>> = {
  staged: ["text", "quiet"],
  evaluating: ["clock", "quiet"],
  awaiting_approval: ["ask", "warn"],
  approved: ["clock", "quiet"],
  shadow: ["find", "quiet"],
  canary: ["clock", "warn"],
  promoted: ["check", "good"],
  rejected: ["cross", "quiet"],
  undecided: ["skip", "quiet"],
  rolled_back: ["history", "quiet"],
};

export function ChangeState({ status }: { status: string }) {
  const words = useChangeWords();
  const [sign, tone] = SIGNS[status as Status] ?? (["warn", "warn"] as const);
  return (
    <State sign={sign} tone={tone}>
      {words.states[status as Status] ?? status}
    </State>
  );
}

/** The numbers of a change, file by file (`GET /evolve/candidates/ID/change?lines=false`). A list never asks for the lines themselves. */
interface Numbers {
  readonly files: readonly { readonly added: number; readonly removed: number }[];
}
export const linesPath = (id: string): string =>
  `/evolve/candidates/${encodeURIComponent(id)}/change`;

/** Who wrote a change: the exact models, or the person whose correction it is. */
export function useAuthors(): (one: AnyChange) => string {
  const words = useLearnWords();
  return (one) => {
    if (isLesson(one)) return words.line.byLesson;
    if (isDamaged(one) || one.authors.length === 0) return words.line.byNobody;
    const names = one.authors.map(({ provider_id, model_id }) => `${provider_id}/${model_id}`);
    return words.line.by(exposed([...new Set(names)].join(", ")));
  };
}

function Size({ id }: { id: string }) {
  const words = useLearnWords();
  const format = useFormat();
  const { data, error } = useRead<Numbers>(`${linesPath(id)}?lines=false`);
  if (data === undefined) return error === null ? null : words.line.noSize;
  const sum = (side: "added" | "removed") =>
    format.number(data.files.reduce((all, file) => all + file[side], 0));
  return words.line.size(data.files.length, sum("added"), sum("removed"));
}

/**
 * One change as an entry of a list. `children` stand below the line, for example the reason or the button of the page.
 * A damaged one has no page of its own content, and says so.
 */
export function ChangeLine({
  one,
  status = standingOf(one),
  children,
}: {
  one: AnyChange;
  /** How it stands now, for a page that keeps an entry which has moved on since its list was read. */
  status?: string | undefined;
  children?: ReactNode;
}) {
  const words = useLearnWords();
  const changeWords = useChangeWords();
  const { kinds } = useReviewWords();
  const format = useFormat();
  const authorsOf = useAuthors();
  const id = idOf(one);
  return (
    <li className="space-y-2 border-t border-subtle py-4 first:border-t-0 first:pt-1">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <ChangeState status={status} />
        <h3 className="min-w-0 basis-60 grow font-semibold">
          <a {...linkTo(changePath(id))} className="underline underline-offset-4">
            {exposed(whatOf(one, changeWords))}
          </a>
        </h3>
      </div>
      {isDamaged(one) ? (
        <p className="text-sm text-secondary">
          {words.list.damaged} <code>{shortChange(id)}</code>
        </p>
      ) : (
        <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-secondary">
          <li>{kinds[one.candidate.trust_ring] ?? one.candidate.trust_ring}</li>
          <li className="empty:hidden">
            <Size id={id} />
          </li>
          <li>{authorsOf(one)}</li>
          <li>{format.time(one.candidate.created_at)}</li>
          <li>
            <code>{shortChange(id)}</code>
          </li>
        </ul>
      )}
      {children}
    </li>
  );
}

const PAGE = 20;

/**
 * The changes of the kernel, the newest first, a page at a time. Every page can also name some whose record is damaged: they are changes too,
 * and a person can still take them back.
 */
export function useChanges(status?: Status) {
  const asked = status === undefined ? "" : `&status=${status}`;
  const found = useList<AnyChange, { readonly unreadable?: readonly AnyChange[] }>(
    `/evolve/queue?limit=${PAGE}${asked}`,
  );
  const data = found.pages?.flatMap(({ items = [], unreadable = [] }) => [...items, ...unreadable]);
  return { ...found, data };
}

/** The button for the next page of a list of changes. */
export function OlderChanges({ found }: { found: ReturnType<typeof useChanges> }) {
  const words = useLearnWords();
  if (!found.isMore) return null;
  return (
    <Button isBusy={found.isReadingMore} onClick={found.more}>
      {words.list.more}
    </Button>
  );
}
