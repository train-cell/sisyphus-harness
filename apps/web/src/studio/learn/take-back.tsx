/**
 * Taking a change back (plan §10.4): one button, and a window that says first what comes back, what goes along and what is in the way. Files
 * that a person has edited are shown in both versions, and they are written over only when the person says so for exactly these edits.
 */
import {
  type AnyChange,
  type CandidateView,
  type ChangeQueue,
  isDamaged,
  type SitePartEdits,
  standingOf,
} from "@harness/bff/wire";
import { CAN_GO, ENDED, idOf, OWNER_UNDO, shortChange, whatOf } from "@harness/cli/history/about";
import type { RolloutStory } from "@harness/protocol";
import { type ReactNode, useId, useState } from "react";
import { type Sent, useChange } from "../../api/change.ts";
import { ApiFailed } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import { Outcome } from "../../ui/consequence.tsx";
import { Dialog } from "../../ui/dialog.tsx";
import { Loaded } from "../../ui/loaded.tsx";
import { Button, Notice, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { useChangeWords } from "./change-words.ts";
import { FileLines } from "./lines.tsx";
import { useLearnWords } from "./words.ts";

/** What the server gives after it: the story as it stands now, and where the copy of the edits lies. */
type Back = RolloutStory & { readonly drift_copy: string | null };

interface Wish {
  readonly reason: string;
  readonly candidate_id: string;
  readonly candidate_sha256: string;
  /** The later changes that the window has named. Another one that came meanwhile stops it. */
  readonly later: readonly string[];
  readonly force_overwrite_drift?: true;
  readonly edited_sha256?: string | null;
}

/** Something has moved on since the look. Nothing was changed, and the window shows how it stands now. */
const MOVED: ReadonlySet<string> = new Set([
  "ERR_STALE_BASE",
  "ERR_LATER_CHANGES",
  "ERR_HUMAN_DRIFT_DETECTED",
]);
/** The switch of the files waits for whatever else the store does. */
const WITHIN_MS = 60_000;

const partOf = (one: AnyChange): string =>
  isDamaged(one) ? one.artifact_id : one.candidate.artifact_id;
const versionOf = (one: AnyChange): string =>
  isDamaged(one) ? one.candidate_sha256 : one.candidate.candidate_sha256;

export function TakeBack({ one, look = "usual" }: { one: AnyChange; look?: "usual" | "danger" }) {
  const words = useLearnWords().back;
  const [isOpen, setOpen] = useState(false);
  const change = useChange<Wish, Back>({
    method: "POST",
    path: `/evolve/rollback/${encodeURIComponent(partOf(one))}`,
    touches: ["/evolve/", "/restore/", "/brake"],
    within: WITHIN_MS,
  });
  const { state, reset } = change;
  const canGo = CAN_GO.includes(standingOf(one));
  // A window that is open stays, also when another one was faster: whoever reads it hears how the change stands.
  if (!canGo && !isOpen && state.at === "open") return null;
  return (
    <div className="space-y-2">
      {canGo && (
        <Button
          isSmall
          look={look}
          sign="history"
          onClick={() => {
            reset();
            setOpen(true);
          }}
        >
          {words.take}
          <span className="sr-only">: {shortChange(idOf(one))}</span>
        </Button>
      )}
      <Dialog isOpen={isOpen} title={words.title} onClose={() => setOpen(false)}>
        <Question one={one} state={state} send={change.send} close={() => setOpen(false)} />
      </Dialog>
      {!isOpen && <Said state={state} />}
    </div>
  );
}

/** How it went, beside the change. Only the kernel says that it is taken back. */
function Said({ state }: { state: Sent<Back> }) {
  const words = useLearnWords().back;
  const { undoneNow, editsAre, states } = useChangeWords();
  if (state.at !== "done") return <Outcome state={state} />;
  const { status, drift_copy } = state.answer;
  const isBack = status === "rolled_back" || status === "rejected";
  return (
    <div role="status" className="space-y-1">
      <State sign={isBack ? "check" : "clock"} tone={isBack ? "good" : "warn"}>
        {isBack ? `${words.done} ${undoneNow}` : words.notYet(states[status])}
      </State>
      {drift_copy !== null && (
        <p className="text-sm break-all text-secondary">{editsAre(drift_copy)}</p>
      )}
    </div>
  );
}

function Question({
  one,
  state,
  send,
  close,
}: {
  one: AnyChange;
  state: Sent<Back>;
  send: (wish: Wish) => Promise<boolean>;
  close: () => void;
}) {
  const usual = useWords();
  const { back: words, approve } = useLearnWords();
  const changeWords = useChangeWords();
  const part = encodeURIComponent(partOf(one));
  const story = useRead<CandidateView>(`/evolve/candidates/${encodeURIComponent(idOf(one))}`);
  const edits = useRead<SitePartEdits>(`/evolve/edits/${part}`);
  /** The person lets exactly these edits go, by their digest. Edits that came later are others. */
  const [lets, setLets] = useState<string | null>(null);

  const isCore = !isDamaged(one) && one.candidate.trust_ring === "ring_1";
  const found = story.data?.story;
  // A change that is not in use yet has written nothing, so no file is in its way.
  const inTheWay = found?.status === "promoted" && edits.data?.drifted === true ? edits.data : null;
  const isLet = inTheWay === null || lets === keyOf(inTheWay);
  const isReady = found !== undefined && edits.data !== undefined && isLet;
  const isSending = state.at === "sending";

  const take = () => {
    if (!isReady || found === undefined) return;
    const wish: Wish = {
      reason: OWNER_UNDO,
      candidate_id: idOf(one),
      candidate_sha256: versionOf(one),
      later: found.later,
      ...(inTheWay === null
        ? {}
        : { force_overwrite_drift: true, edited_sha256: inTheWay.live_sha256 }),
    };
    void send(wish).then((isDone) => isDone && close());
  };

  return (
    <>
      <p className="font-medium">{exposed(whatOf(one, changeWords))}</p>
      <Loaded found={story}>
        {({ story: { status, later, before_sha256 } }) => (
          <div className="space-y-3 text-secondary">
            <p>
              {ENDED.includes(status)
                ? approve.standsNow(changeWords.states[status])
                : status !== "promoted"
                  ? words.notInUse
                  : before_sha256 === null
                    ? words.goesAway
                    : words.comesBack}
            </p>
            {later.length > 0 && <Later part={part} ids={later} />}
            {isCore && status === "promoted" && <p>{words.core}</p>}
          </div>
        )}
      </Loaded>
      <Loaded found={edits}>
        {() =>
          inTheWay !== null && (
            <Notice tone="warn" sign="warn" title={words.edited}>
              <p>{words.editedAbout}</p>
              {inTheWay.live_sha256 === null ? (
                <p>{words.deleted}</p>
              ) : (
                <FileLines files={inTheWay.files} />
              )}
              <Agree isOn={isLet} onChange={(isOn) => setLets(isOn ? keyOf(inTheWay) : null)}>
                {words.letThemGo}
              </Agree>
            </Notice>
          )
        }
      </Loaded>
      <Moved state={state} />
      <div className="flex flex-wrap gap-3">
        <Button onClick={close}>{usual.sent.no}</Button>
        <Button look="danger" isBusy={isSending || !isReady} onClick={take}>
          {isSending ? usual.sent.sending : words.yes}
        </Button>
      </div>
    </>
  );
}

const keyOf = ({ live_sha256 }: SitePartEdits): string => live_sha256 ?? "deleted";

function Moved({ state }: { state: Sent<unknown> }) {
  const words = useLearnWords().back;
  if (state.at === "refused" && state.error instanceof ApiFailed && MOVED.has(state.error.code))
    return (
      <Notice role="alert" tone="warn" sign="ask" title={words.moved}>
        <p>{words.movedAbout}</p>
      </Notice>
    );
  return <Outcome state={state} />;
}

/** The later changes of the same part, by name. They stand on this one, so they cannot stay without it. */
function Later({ part, ids }: { part: string; ids: readonly string[] }) {
  const changeWords = useChangeWords();
  const { data } = useRead<ChangeQueue>(`/evolve/queue?artifact_id=${part}&limit=200`);
  const all = [...(data?.items ?? []), ...(data?.unreadable ?? [])];
  return (
    <div>
      <p>{changeWords.withLater}</p>
      <ul className="mt-1 list-disc space-y-1 ps-5">
        {ids.map((id) => {
          const one = all.find((other) => idOf(other) === id);
          return (
            <li key={id}>
              <code>{shortChange(id)}</code>
              {one !== undefined && `: ${exposed(whatOf(one, changeWords))}`}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Agree({
  isOn,
  onChange,
  children,
}: {
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3 text-primary">
      <input
        id={id}
        type="checkbox"
        checked={isOn}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-5 shrink-0 accent-amber"
      />
      <label htmlFor={id}>{children}</label>
    </div>
  );
}
