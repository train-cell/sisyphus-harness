/** Where a run stands, what proves its result, and what it has changed: the same record and the same counting as on the page of the Studio. */
import type { DiffView, PhoneRunView } from "@harness/bff/wire";
import { useState } from "react";
import { proofOf } from "../run/proof.ts";
import { nowOf } from "../run/states.ts";
import { exposedInText, exposedName } from "../ui/text.ts";
import { useLive } from "./context.ts";
import { type Sign, State } from "./icons.tsx";
import { usePolled } from "./poll.ts";
import { Sheet } from "./sheet.tsx";
import type { Words } from "./words.ts";

const LOOK_EVERY_MS = 10_000;
/** More lines than this make a phone slow, and nobody reads them there. */
const MOST_LINES = 2_000;

/** The run as the record has it now. */
export const useRun = (runId: string | null) =>
  usePolled<PhoneRunView>(
    runId === null ? null : `/runs/${encodeURIComponent(runId)}`,
    LOOK_EVERY_MS,
  );

/** What a run does now. A run that has asked its person waits, whatever it was doing. */
export const doingOf = ({ run, is_lost, approvals }: PhoneRunView, words: Words): string => {
  const isAsking = approvals.questions.length > 0;
  const state = isAsking ? "waiting_approval" : nowOf({ ...run, is_lost });
  return words.runStates[state] ?? state;
};

const ENDED_WELL = "succeeded";
const SIGNS: Readonly<Record<string, "ok" | "warn" | "fail">> = {
  failed: "fail",
  cancelled: "warn",
  budget_exhausted: "warn",
  undone: "warn",
};

/** What proves the result. A model that says that it is done proves nothing. */
export function proofIn(
  { run }: PhoneRunView,
  words: Words,
): { readonly text: string; readonly sign: Extract<Sign, "ok" | "warn" | "fail" | "wait"> } {
  const state = nowOf({ ...run, is_lost: false });
  if (state !== ENDED_WELL) {
    const sign = SIGNS[state];
    return sign === undefined
      ? { text: words.proofNotYet, sign: "wait" }
      : { text: words.runStates[state] ?? state, sign };
  }
  const { passed, all } = proofOf(run);
  if (all === 0) return { text: words.proofNone, sign: "warn" };
  return passed < all
    ? { text: words.proofPartly(passed, all), sign: "warn" }
    : { text: words.proofPassed(all), sign: "ok" };
}

export function Proof({ runId }: { readonly runId: string }) {
  const { words } = useLive();
  const { data } = useRun(runId);
  const [isOpen, setOpen] = useState(false);
  if (data === undefined) return null;
  const { text, sign } = proofIn(data, words);
  return (
    <div className="card">
      <State sign={sign}>{text}</State>
      <button type="button" onClick={() => setOpen(true)}>
        {words.seeChanges}
      </button>
      {isOpen ? (
        <Sheet title={words.changesTitle} onClose={() => setOpen(false)}>
          <Changes runId={runId} />
        </Sheet>
      ) : null}
    </div>
  );
}

function Changes({ runId }: { readonly runId: string }) {
  const { words } = useLive();
  const { data, failure } = usePolled<DiffView>(`/files/diff?run=${encodeURIComponent(runId)}`, 0);
  if (data === undefined)
    return failure === undefined ? (
      <State sign="wait" role="status">
        {words.statusLoading}
      </State>
    ) : (
      <State sign="fail" role="alert">
        {words.changesFailed}
      </State>
    );
  if (data.files.length === 0) return <p className="note">{words.changesNone}</p>;
  let left = MOST_LINES;
  return (
    <>
      {data.files.map((file) => {
        const lines = file.lines.slice(0, left);
        left -= lines.length;
        const isCut = file.why !== null || lines.length < file.lines.length;
        return (
          <article key={file.path} className="stack">
            <h4>
              {exposedName(file.path)}{" "}
              <span className="help">
                {`${words.changedHow[file.how]} · +${file.added} −${file.removed}`}
              </span>
            </h4>
            {lines.length === 0 ? null : (
              <pre className="details">
                {lines.map((line, at) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one answer never move
                    key={at}
                    className={line.sign === "+" ? "added" : line.sign === "-" ? "removed" : "same"}
                  >
                    {line.sign === "~"
                      ? `… ${words.linesLeftOut}\n`
                      : `${line.sign}${exposedInText(line.text)}\n`}
                  </span>
                ))}
              </pre>
            )}
            {isCut ? <State sign="warn">{words.changesCut}</State> : null}
          </article>
        );
      })}
    </>
  );
}
