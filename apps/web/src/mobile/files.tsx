/**
 * The files of a question on a phone, with every line that the kernel has made for it (D240). When the phone was not given all of them it says why, and
 * the yes is said at the computer.
 */
import type { FilesCard, Question } from "@harness/bff/wire";
import { exposedInText, exposedName } from "../ui/text.ts";
import { useLive } from "./context.ts";
import { State } from "./icons.tsx";
import { usePolled } from "./poll.ts";

export interface FilesFound {
  readonly card: FilesCard | undefined;
  readonly failure: unknown;
}

/** Read once for each question: its lines never change. */
export function useFilesCard({ approval_id, files }: Question): FilesFound {
  const path = files === undefined ? null : `/approvals/${encodeURIComponent(approval_id)}/files`;
  const { data, failure } = usePolled<FilesCard>(path, 0);
  return { card: data, failure };
}

const COLORS = { "+": "added", "-": "removed", " ": "same", "~": "same" } as const;

export function FilesFacts({ found: { card, failure } }: { readonly found: FilesFound }) {
  const { words } = useLive();
  const say = words.files;
  if (card === undefined)
    return failure === undefined ? (
      <State sign="wait" role="status">
        {say.loading}
      </State>
    ) : (
      <State sign="fail" role="alert">
        {say.failed}
      </State>
    );
  return (
    <>
      {card.files.map(({ path, how, added, removed, lines, missing, partial, why }) => (
        <section key={path} className="stack" aria-label={exposedName(path)}>
          <h4>
            {`${exposedName(path)} (${say.how[how]}${added === null || removed === null ? "" : `, +${added} −${removed}`})`}
          </h4>
          {why === null ? null : <State sign="warn">{say.why[why]}</State>}
          {missing === 0 ? null : <State sign="warn">{say.missing(missing)}</State>}
          {partial === 0 ? null : <State sign="warn">{say.partial(partial)}</State>}
          {lines.length === 0 ? null : (
            <pre className="details lines">
              {lines.map(({ sign, text }, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one question never move
                <span key={at} className={COLORS[sign]}>
                  {sign === "~" ? "⋯\n" : `${sign} ${exposedInText(text)}\n`}
                </span>
              ))}
            </pre>
          )}
        </section>
      ))}
      {card.is_whole ? null : (
        <State sign="warn">{`${card.is_too_long ? say.tooLong : say.notWhole} ${say.atComputer}`}</State>
      )}
    </>
  );
}
