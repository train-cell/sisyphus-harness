/**
 * /learn/gaps: what was missing when the harness tried to work, and how often, in the last 30 days (plan §10.2; M7.4 R8). The text of a
 * gap is the engine's, and stands as text. Growing the harness by itself is not there yet: that is said here, and nothing is asked.
 */
import { useState } from "react";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { exposed } from "../../ui/text.ts";
import { LearnPage } from "./head.tsx";
import { useLearnWords } from "./words.ts";

/** One kind of gap, with how often the kernel counted it (`GET /api/v1/evolve/gaps`). */
interface GapCount {
  readonly gap_signature: string;
  readonly count: number;
}

const DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What was missing, in words. The observer writes `tool:NAME` for a tool that is not there, and `TOOL:CODE` for a step that its tool could not
 * do (`diagnose.py`), so the code says what was missing and not the tool. For anything else the page has only its short name.
 */
function kindOf(
  signature: string,
  words: { readonly kinds: Readonly<Record<string, string>>; readonly noKindWords: string },
): string {
  const [tool = "", code = ""] = signature.split(":");
  const kind = tool === "tool" ? tool : code;
  return Object.hasOwn(words.kinds, kind)
    ? (words.kinds[kind] ?? words.noKindWords)
    : words.noKindWords;
}

export default function Gaps(_: PageProps) {
  const words = useLearnWords();
  // Read once: a new time on every render would ask again on every render.
  const [since] = useState(() => new Date(Date.now() - DAYS * DAY_MS).toISOString());
  const found = useRead<{ items: GapCount[] }>(`/evolve/gaps?since=${encodeURIComponent(since)}`);
  return (
    <LearnPage path="/learn/gaps" about={words.gaps.about}>
      <Loaded found={found}>
        {(data) =>
          data.items.length === 0 ? (
            <Empty sign="skip" title={words.gaps.none}>
              <p>{words.gaps.noneAbout}</p>
            </Empty>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-secondary">
                  <th scope="col" className="py-1 pr-4 font-medium">
                    {words.gaps.column.what}
                  </th>
                  <th scope="col" className="py-1 text-right font-medium">
                    {words.gaps.column.times}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((gap) => (
                  <tr key={gap.gap_signature} className="border-t border-subtle">
                    <th scope="row" className="py-1 pr-4 text-left font-normal">
                      <span className="block">{kindOf(gap.gap_signature, words.gaps)}</span>
                      <code className="block break-all text-xs text-secondary">
                        {exposed(gap.gap_signature)}
                      </code>
                    </th>
                    <td className="py-1 text-right tabular-nums">{words.gaps.times(gap.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
      </Loaded>
      <section className="mt-6 space-y-1" aria-labelledby="grow-title">
        <h2 id="grow-title" className="text-lg font-semibold">
          {words.gaps.grow.title}
        </h2>
        <p className="text-sm text-secondary">{words.gaps.grow.text}</p>
      </section>
    </LearnPage>
  );
}
