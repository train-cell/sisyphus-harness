/** The newest runs to choose from, on a page about one run whose address names none. The menu opens such a page without a run. */
import type { RunList } from "@harness/bff/wire";
import { useRead } from "../../api/read.ts";
import { linkTo } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Part } from "../../ui/page.tsx";
import { oneLine } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { isOwn, RunState } from "../work/listed.tsx";
import { useHistoryWords } from "./words.ts";

/** More of them have the page of the history, with its filters. */
const MOST = 20;

export function ChooseRun({ to }: { to: string }) {
  const words = useHistoryWords();
  const common = useWords();
  const format = useFormat();
  const newest = useRead<RunList>("/runs?limit=100");
  return (
    <Part title={words.choose} about={words.chooseAbout}>
      <Loaded found={newest}>
        {({ runs }) => {
          const own = runs.filter(isOwn).slice(0, MOST);
          if (own.length === 0) return <Empty sign="history" title={common.start.noProof} />;
          return (
            <ul aria-label={words.choose} className="space-y-2">
              {own.map((run) => (
                <li key={run.run_id}>
                  <a
                    {...linkTo(`${to}/${encodeURIComponent(run.run_id)}`)}
                    className="block rounded-md border border-control bg-surface p-3 hover:border-strong"
                  >
                    <span className="block font-medium wrap-anywhere">
                      {oneLine(run.goal, 160)}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-secondary">
                      <RunState run={run} />
                      {format.time(run.created_at)}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          );
        }}
      </Loaded>
    </Part>
  );
}
