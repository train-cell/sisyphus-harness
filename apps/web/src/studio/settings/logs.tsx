/**
 * Logs (plan §15, §14): the traces of the runs, newest first, with the failed ones marked. A trace holds the names, counts and times of its
 * steps and never the text of a run, so the page shows no secret. The numbers of the metrics are on their own page, which this one links to.
 */
import type { MethodResults } from "@harness/protocol";
import { useState } from "react";
import { useList } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Switch } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Fact, Facts, Notice, State } from "../../ui/parts.tsx";
import { exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Trace = MethodResults["ledger.list_traces"]["items"][number];

export default function Logs(_: PageProps) {
  const words = useSettingsWords();
  const format = useFormat();
  const found = useList<Trace>("/traces");
  const [onlyErrors, setOnlyErrors] = useState(false);
  const traces = found.data ?? [];
  // A trace with a failed step comes first; inside each group the order of the server stays.
  const shown = [...traces]
    .filter((one) => !onlyErrors || one.errors > 0)
    .sort((a, b) => Number(b.errors > 0) - Number(a.errors > 0));
  const failed = traces.filter((one) => one.errors > 0).length;
  const slowest = traces.reduce((most, one) => Math.max(most, one.wall_ms), 0);
  return (
    <Page title={words.logs.title} about={words.logs.about}>
      <Part title={words.logs.numbers}>
        {found.error !== null && found.data === undefined ? (
          <Notice tone="warn" sign="ask" title={words.logs.failedToRead} />
        ) : found.data === undefined ? (
          <p className="text-secondary">{words.logs.loading}</p>
        ) : traces.length === 0 ? (
          <p className="text-secondary">{words.logs.none}</p>
        ) : (
          <Facts>
            <Fact name={words.logs.listed}>{format.number(traces.length)}</Fact>
            <Fact name={words.logs.failedCount}>{format.number(failed)}</Fact>
            <Fact name={words.logs.slowest}>{format.duration(slowest)}</Fact>
            {found.isMore && <Fact name={words.logs.more}>{words.logs.moreAbout}</Fact>}
          </Facts>
        )}
        <a href="/metrics" className="underline underline-offset-4">
          {words.logs.metrics}
        </a>
      </Part>
      {traces.length > 0 && (
        <Part title={words.logs.list}>
          <Switch
            label={words.logs.onlyErrors}
            isOn={onlyErrors}
            isBusy={false}
            onChange={setOnlyErrors}
          />
          {shown.length === 0 ? (
            // The filter hides every trace: only then is it said, the numbers above already show that there are traces.
            <p className="text-secondary">{words.logs.noneWithError}</p>
          ) : (
            <ul aria-label={words.logs.list} className="space-y-2">
              {shown.map((one) => (
                <li
                  key={one.trace_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-subtle p-3"
                >
                  <span className="min-w-0 break-all font-semibold">{exposedName(one.name)}</span>
                  <span className="text-secondary">{format.time(one.ended_utc)}</span>
                  <span className="text-secondary">
                    {words.logs.steps(format.number(one.spans))}
                  </span>
                  <span className="text-secondary">{format.duration(one.wall_ms)}</span>
                  {one.errors > 0 ? (
                    <State sign="warn" tone="bad">
                      {words.logs.failed(format.number(one.errors))}
                    </State>
                  ) : (
                    <State sign="check" tone="good">
                      {words.logs.fine}
                    </State>
                  )}
                </li>
              ))}
            </ul>
          )}
          {found.isMore && (
            <Button isBusy={found.isReadingMore} onClick={found.more}>
              {words.logs.more}
            </Button>
          )}
        </Part>
      )}
    </Page>
  );
}
