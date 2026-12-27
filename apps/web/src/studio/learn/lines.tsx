/**
 * The lines of files, as the server has compared them: what comes, what goes, and what is left out. They were written by a model or by a
 * person, so they are text and nothing else, and a sign that nobody would see is written out.
 */
import type { SiteChangeFile } from "@harness/bff/wire";
import { State } from "../../ui/parts.tsx";
import { exposed, exposedInText, exposedName } from "../../ui/text.ts";
import { useChangeWords } from "./change-words.ts";
import { useLearnWords } from "./words.ts";

const COLORS = { "+": "bg-pass/12", "-": "bg-fail/12", " ": "", "~": "" } as const;

/** `of` is the short name of the change, where a page shows the lines of more than one: two boxes with one name cannot be told apart. */
export function FileLines({ files, of }: { files: readonly SiteChangeFile[]; of?: string }) {
  const words = useLearnWords();
  if (files.length === 0) return <p className="text-secondary">{words.lines.none}</p>;
  return (
    <div className="space-y-4">
      {files.map((file) => (
        <OneFile key={file.path} file={file} of={of} />
      ))}
    </div>
  );
}

function OneFile({ file, of }: { file: SiteChangeFile; of: string | undefined }) {
  const words = useLearnWords();
  const { files: how } = useChangeWords();
  const name = exposedName(file.path);
  const label = words.lines.of(of === undefined ? name : `${name}, ${of}`);
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="text-sm">
        <code className="break-all text-primary">{name}</code>{" "}
        <span className="text-secondary">{how[file.how]}</span>
      </p>
      {file.lines.length > 0 && (
        <section
          aria-label={label}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls has to be reached with the keyboard
          tabIndex={0}
          className="max-h-96 overflow-auto rounded-md border border-subtle"
        >
          <table className="w-full border-collapse font-mono text-sm">
            <caption className="sr-only">{label}</caption>
            <thead className="sr-only">
              <tr>
                <th scope="col">{words.lines.what}</th>
                <th scope="col">{words.lines.text}</th>
              </tr>
            </thead>
            <tbody>
              {file.lines.map((line, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a line of a diff has no name but its place
                <tr key={at} className={`align-top ${COLORS[line.sign]}`}>
                  <td className="w-7 ps-2 text-muted select-none">
                    <span aria-hidden="true">{line.sign === "~" ? "…" : line.sign}</span>
                    <span className="sr-only">{words.lines.signs[line.sign]}</span>
                  </td>
                  <td className="py-px pe-3 break-words whitespace-pre-wrap">
                    {line.sign === "~" ? "" : exposedInText(line.text)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {file.missing > 0 && (
        <State sign="warn" tone="warn">
          {words.lines.missing(file.missing)}
        </State>
      )}
      {file.lines.length === 0 && file.why !== null && (
        <p className="text-sm text-secondary">
          {Object.hasOwn(words.lines.whys, file.why) ? (
            words.lines.whys[file.why]
          ) : (
            <span lang="en">{exposed(file.why)}</span>
          )}
        </p>
      )}
    </div>
  );
}
