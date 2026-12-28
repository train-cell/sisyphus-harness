/**
 * The files that the run itself wrote, each with its size and a way to open it. The diff below says what is different now, whoever has done it.
 * This list comes out of the record of the run, so a file that has gone since stands in it too.
 */
import type { MadeView } from "@harness/bff/wire";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { get, isSignedOut } from "../api/client.ts";
import { linkTo, pathTo } from "../ui/address.ts";
import { useFormat } from "../ui/format.ts";
import { Wrong } from "../ui/parts.tsx";
import { exposedName } from "../ui/text.ts";
import { useWords } from "../words/index.ts";

/** `files`: the last event after which there can be another one. */
export function Made({ runId, files }: { runId: string; files: number }) {
  const words = useWords().made;
  const format = useFormat();
  const id = useId();
  const { data, error, refetch } = useQuery({
    queryKey: ["made", runId, files],
    queryFn: ({ signal }) =>
      get<MadeView>(`/files/made?run=${encodeURIComponent(runId)}`, { signal }),
    // A pane can go on to another run, and the files of the one before are not its files.
    placeholderData: (before) => (before?.run_id === runId ? before : undefined),
  });
  if (data === undefined)
    return error === null || isSignedOut(error) ? null : (
      <Wrong error={error} title={words.failed} onAgain={() => void refetch()} />
    );
  if (data.files.length === 0) return null;
  return (
    <section aria-labelledby={id} className="space-y-1.5">
      <h3 id={id} className="font-semibold">
        {words.title}
      </h3>
      <ul className="divide-y divide-subtle rounded-md border border-strong bg-surface">
        {data.files.map(({ path, how, bytes, hidden }) => {
          const name = exposedName(path);
          const about = hidden ? words.hidden : bytes === null ? words.gone : format.bytes(bytes);
          return (
            <li key={path} className="flex flex-wrap items-baseline gap-x-2.5 px-3 py-1.5">
              {hidden || bytes === null ? (
                <span className="min-w-0 font-mono text-sm">{name}</span>
              ) : (
                <a
                  {...linkTo(pathTo(`/work/files/${runId}`, "file", path))}
                  className="inline-flex min-h-6 min-w-0 items-center font-mono text-sm underline underline-offset-4"
                >
                  {name}
                </a>
              )}
              <span className="text-sm text-secondary">
                {words.how[how]} · {about}
              </span>
            </li>
          );
        })}
      </ul>
      {data.more > 0 && <p className="text-sm text-secondary">{words.more(data.more)}</p>}
    </section>
  );
}
