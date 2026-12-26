/**
 * The fork from a turn (plan H13): what the new conversation does not have is read first and said above the button, once for a fork with
 * the words only and once for one with the files of the turn. Nothing is made until somebody says yes to it.
 */
import type { Begun, ForkedFiles, Gap, LeftFile, Look, Pins, Run, Way } from "@harness/bff/wire";
import { useId, useState } from "react";
import { useChange } from "../../api/change.ts";
import { ApiFailed, LONG_MS } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import { linkTo } from "../../ui/address.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { TextArea } from "../../ui/fields.tsx";
import { Wrong } from "../../ui/parts.tsx";
import { exposedName, oneLine } from "../../ui/text.ts";
import { useActionWords } from "./action-words.ts";
import { Card } from "./actions.tsx";

type ForkWords = ReturnType<typeof useActionWords>["fork"];
type Made = Pick<ForkedFiles, "session_id"> & Partial<Pick<ForkedFiles, "copy">>;
interface Wish {
  readonly turn: number;
  readonly files: boolean;
}

/** So many names of files stand in a sentence or a list. */
const NAMED = 5;

export function Fork({ run, sessionTurn }: { run: Run; sessionTurn: number }) {
  const { fork: words } = useActionWords();
  const session = encodeURIComponent(run.session_id);
  const look = useRead<Look>(`/sessions/${session}/fork?turn=${sessionTurn}`, { within: LONG_MS });
  const [hasFiles, setHasFiles] = useState(false);
  const change = useChange<Wish, Made>({
    ...{ method: "POST", path: `/sessions/${session}/fork`, touches: ["/sessions"] },
    within: LONG_MS,
  });
  const made = change.state.at === "done" ? change.state.answer : null;
  const card = { sign: "copy", title: words.title, about: words.about } as const;

  if (look.data === undefined) {
    const isNotKept = look.error instanceof ApiFailed && look.error.status === 404;
    return (
      <Card {...card}>
        {look.error !== null && !isNotKept ? (
          <Wrong error={look.error} onAgain={() => void look.refetch()} />
        ) : (
          <p role="status">{isNotKept ? words.noLook : words.reading}</p>
        )}
      </Card>
    );
  }
  const { files, pins } = look.data;
  const way: Way = hasFiles && files !== null ? files : look.data.words;
  return (
    <Card {...card}>
      <div className="space-y-4">
        <WayField
          words={words}
          hasFiles={hasFiles}
          onChange={files === null ? null : setHasFiles}
        />
        <Named title={words.gaps}>
          {way.gaps.length === 0 && !(hasFiles && files !== null && files.left.length > 0) ? (
            <p>{words.noGaps}</p>
          ) : (
            <List name={words.gaps} lines={way.gaps.map((gap) => gapWords(gap, words))} />
          )}
          {hasFiles && files !== null && (
            <>
              <Left files={files.left} words={words} />
              <p>{words.back(files.back)}</p>
            </>
          )}
        </Named>
        <Named title={words.pins}>
          <List name={words.pins} lines={pinLines(pins, words)} />
        </Named>
        <ConsequenceButton
          change={change}
          body={{ turn: sessionTurn, files: hasFiles && files !== null }}
          look="usual"
          title={words.question}
          about={
            <>
              <p>{words.dialog}</p>
              {hasFiles && files !== null && <p>{words.dialogFiles}</p>}
            </>
          }
          yes={words.yes}
        >
          {words.button}
        </ConsequenceButton>
        {made !== null && (
          <div role="status" className="space-y-2 wrap-anywhere">
            <p>{words.done(made.session_id)}</p>
            {made.copy !== undefined && (
              <>
                <p>{words.copy(exposedName(made.copy.folder), exposedName(made.copy.branch))}</p>
                <Left files={made.copy.left} words={words} />
              </>
            )}
          </div>
        )}
        {made !== null && <NextTask sessionId={made.session_id} />}
      </div>
    </Card>
  );
}

/** `onChange` is null when no files can come along. */
function WayField({
  words,
  hasFiles,
  onChange,
}: {
  words: ForkWords;
  hasFiles: boolean;
  onChange: ((hasFiles: boolean) => void) | null;
}) {
  const name = useId();
  if (onChange === null) return <p>{words.noFiles}</p>;
  return (
    <fieldset>
      <legend className="mb-2 font-medium">{words.way}</legend>
      <div className="space-y-2">
        {([false, true] as const).map((one) => {
          const [title, about] = one ? words.ways.files : words.ways.words;
          return (
            <label
              key={title}
              className="flex gap-3 rounded-md border border-strong bg-surface p-3 hover:border-control has-checked:border-amber has-checked:bg-amber-soft"
            >
              <input
                type="radio"
                name={name}
                checked={hasFiles === one}
                onChange={() => onChange(one)}
                className="mt-1 size-4 shrink-0 accent-amber"
              />
              <span className="min-w-0">
                <span className="block font-medium">{title}</span>
                <span className="block text-sm text-secondary">{about}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function Named({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="font-medium">{title}</p>
      {children}
    </div>
  );
}

function List({ name, lines }: { name: string; lines: readonly string[] }) {
  if (lines.length === 0) return null;
  return (
    <ul aria-label={name} className="list-disc space-y-1 pl-5 wrap-anywhere">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** The files that do not come back as they were. The record has a reason for each, and the path "." stands for a whole command. */
function Left({ files, words }: { files: readonly LeftFile[]; words: ForkWords }) {
  if (files.length === 0) return null;
  return (
    <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5 wrap-anywhere">
      {files.map(({ path, why }, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two commands can have the same path and the same reason, and the list never changes
        <li key={`${at}/${path}`}>
          {path === "." ? (
            words.wholeCommand
          ) : (
            <span className="font-mono">{exposedName(path)}</span>
          )}
          : {words.left[why] ?? oneLine(why, 300)}
        </li>
      ))}
    </ul>
  );
}

/** The next task of a fork, in a copy of its own: it begins in the new conversation, and nothing starts before somebody says yes to it. */
function NextTask({ sessionId }: { sessionId: string }) {
  const { fork: words, again } = useActionWords();
  const headingId = useId();
  const [goal, setGoal] = useState("");
  const change = useChange<{ text: string; mode: "worktree" }, Begun>({
    ...{ method: "POST", path: `/sessions/${encodeURIComponent(sessionId)}/messages` },
    ...{ touches: ["/runs"], within: LONG_MS },
  });
  const { state } = change;
  return (
    <section aria-labelledby={headingId} className="space-y-2 border-t border-control pt-4">
      <h5 id={headingId} className="font-semibold">
        {words.nextTitle}
      </h5>
      <p className="text-secondary">{words.nextAbout}</p>
      <TextArea label={words.nextGoal} value={goal} onChange={setGoal} rows={3} />
      {goal.trim() === "" ? (
        <p className="text-sm text-secondary">{words.nextEmpty}</p>
      ) : (
        <ConsequenceButton
          change={change}
          body={{ text: goal, mode: "worktree" }}
          look="usual"
          title={words.nextQuestion}
          about={words.nextDialog}
          yes={words.nextYes}
          done={words.nextDone}
        >
          {words.nextButton}
        </ConsequenceButton>
      )}
      {state.at === "done" && <NewRun runId={state.answer.run_id} label={again.open} />}
    </section>
  );
}

export const NewRun = ({ runId, label }: { runId: string; label: string }) => (
  <a {...linkTo(`/runs/${encodeURIComponent(runId)}`)} className="inline-block underline">
    {label}
  </a>
);

const short = (commit: string | null, none: string): string => commit?.slice(0, 12) ?? none;

function gapWords(gap: Gap, { gap: words }: ForkWords): string {
  switch (gap.code) {
    case "folder_gone":
      return words.folderGone(exposedName(gap.root));
    case "context_not_kept":
      return words.contextNotKept;
    case "base_moved": {
      const say = gap.copied ? words.baseMovedCopied : words.baseMoved;
      return say(short(gap.was, words.noCommit), short(gap.now, words.noCommit));
    }
    case "files_moved":
      return words.filesMoved(gap.was, gap.now);
    case "files_not_kept":
      return words.filesNotKept;
    case "others_changed": {
      const some = gap.paths.slice(0, NAMED).map(exposedName).join(", ");
      return words.othersChanged(gap.paths.length, gap.paths.length > NAMED ? `${some}, …` : some);
    }
    case "model_differs":
      return words.modelDiffers(oneLine(gap.was, 200), oneLine(gap.now, 200));
    case "parts_not_kept":
      return words.partsNotKept;
  }
}

/** What the record has, line by line. A thing that was not kept is said so. It is never shown as 0. */
function pinLines(pins: Pins, { pin: words }: ForkWords): string[] {
  const { commit, changed, model, tools, parts } = pins;
  return [
    commit === null ? words.noCommit : words.commit(commit.slice(0, 12)),
    changed === null ? words.noChanged : words.changed(changed),
    words.contract,
    model === null ? words.noModel : words.model(oneLine(model, 200)),
    tools === null ? words.noTools : words.tools(tools.length),
    parts === null ? words.noParts : words.parts(parts.length),
  ];
}
