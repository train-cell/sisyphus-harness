/**
 * The history of this computer (plan H13 "History"): the runs in groups of days, the newest first, and the filters that find one. The
 * filters are form fields and stand in the address behind `#`, so a reload keeps them. With words the page asks the search of the
 * conversations, which finds Greek without accents, and shows the place where the words were found.
 */

import type { NamedHit, RunList } from "@harness/bff/wire";
import { type FormEvent, useEffect, useState } from "react";
import { useList, useRead } from "../../api/read.ts";
import { Conversation } from "../../run/conversation.tsx";
import { endOfState } from "../../run/proof.ts";
import { nowOf } from "../../run/states.ts";
import { linkTo, rename, useHash } from "../../ui/address.ts";
import { Choice, TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { useLayout } from "../../ui/layout.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, State } from "../../ui/parts.tsx";
import { oneLine } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { OWN_RUNS } from "../work/listed.tsx";
import {
  ENDS,
  type Filters,
  filtersOf,
  groupDays,
  hashOf,
  NO_FILTERS,
  pathOf,
  problemsOf,
} from "./filters.ts";
import { markedOf } from "./marks.ts";
import { MonitorLink } from "./monitor.tsx";
import { useHistoryWords } from "./words.ts";

type Run = RunList["runs"][number];

export default function History() {
  const words = useHistoryWords();
  const usual = useWords();
  const language = useLayout(({ language }) => language);
  const format = useFormat();
  const hash = useHash();
  const filters = filtersOf(hash);
  const [draft, setDraft] = useState<Filters>(filters);
  // The address is the truth: whatever it says when it changes, the form shows.
  useEffect(() => setDraft(filtersOf(hash)), [hash]);
  const problems = problemsOf(draft);
  const isSearch = filters.words.trim() !== "";
  const runs = useList<Run>(isSearch ? null : pathOf(filters), "runs");
  const hits = useList<NamedHit>(isSearch ? pathOf(filters) : null, "items");
  // The projects of the newest runs. The overview asks the same, so the answer is often there already.
  const newest = useRead<RunList>(OWN_RUNS);
  const names = { ...newest.data?.projects, ...runs.projects };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (problemsOf(draft).from || problemsOf(draft).to) return;
    rename(`/history${hashOf(draft)}`);
  };

  return (
    <Page title={words.title} about={words.about}>
      <MonitorLink />
      <Part title={words.find}>
        <form aria-label={words.find} onSubmit={submit} className="@container">
          {/* The columns follow the room that there is for words, so a larger text gets fewer of them. */}
          <div className="grid gap-4 @min-[30rem]:grid-cols-2 @min-[48rem]:grid-cols-3">
            <Choice
              label={words.project}
              hint={words.projectHint}
              value={draft.project}
              options={[["", words.projectAny], ...projectsIn(names, draft.project)]}
              onChange={(project) => setDraft({ ...draft, project })}
            />
            <TextField
              label={words.branch}
              hint={words.branchHint}
              value={draft.branch}
              onChange={(branch) => setDraft({ ...draft, branch })}
            />
            <Choice
              label={words.ends}
              value={draft.ends}
              options={[
                ["", words.endsAny],
                ...ENDS.map((end) => [end, usual.states[end] ?? end] as const),
              ]}
              onChange={(ends) => setDraft({ ...draft, ends })}
            />
            <Choice
              label={words.whose}
              hint={words.whoseHint}
              value={draft.whose}
              options={[
                ["", words.whoseMine],
                ["all", words.whoseAll],
              ]}
              onChange={(whose) => setDraft({ ...draft, whose })}
            />
            <TextField
              label={words.from}
              hint={words.dayHint}
              problem={problems.from ? words.dayWrong : null}
              value={draft.from}
              onChange={(from) => setDraft({ ...draft, from })}
            />
            <TextField
              label={words.to}
              hint={words.dayHint}
              problem={problems.to ? words.dayWrong : null}
              value={draft.to}
              onChange={(to) => setDraft({ ...draft, to })}
            />
            <TextField
              label={words.words}
              hint={words.wordsHint}
              value={draft.words}
              onChange={(text) => setDraft({ ...draft, words: text })}
            />
            <div className="flex flex-wrap items-center gap-3 @min-[30rem]:col-span-2 @min-[48rem]:col-span-3">
              <Button type="submit" look="main">
                {words.apply}
              </Button>
              <Button onClick={() => rename(`/history${hashOf(NO_FILTERS)}`)}>{words.clear}</Button>
            </div>
          </div>
        </form>
      </Part>

      {isSearch ? (
        <Part title={words.listOfWords}>
          <p className="mb-3 text-sm text-secondary">{words.searched}</p>
          <Loaded found={hits}>
            {(data) => {
              // Nothing is found, or what is found is shown with its words.
              if (data.length === 0 && !hits.isMore)
                return (
                  <Empty sign="find" title={words.none}>
                    <p>{words.noWords}</p>
                  </Empty>
                );
              return (
                <>
                  <p className="text-sm text-secondary">{words.passed(data.length)}</p>
                  <ol className="mt-3 space-y-3">
                    {data.map((hit) => (
                      <li key={hit.entry_id} className="rounded-md border border-control p-3">
                        <p className="text-sm text-secondary wrap-anywhere">
                          {hit.conversation !== null && `${oneLine(hit.conversation, 80)} · `}
                          {oneLine(names[hit.project_id] ?? hit.project_id, 80)} ·{" "}
                          {words.role[hit.role]} · {format.time(hit.created_at)}
                        </p>
                        <p className="mt-1">
                          {markedOf(oneLine(hit.passage, 400), filters.words).map((piece, index) =>
                            piece.found ? (
                              // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one passage have no ids and are never reordered
                              <mark key={index} className="rounded-sm bg-amber/30 text-[inherit]">
                                {piece.text}
                              </mark>
                            ) : (
                              // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one passage have no ids and are never reordered
                              <span key={index}>{piece.text}</span>
                            ),
                          )}
                        </p>
                        <a
                          {...linkTo(
                            `/history${hashOf({ ...NO_FILTERS, session: hit.session_id })}`,
                          )}
                          className="mt-2 inline-block text-sm underline"
                        >
                          {words.runsOfHit}
                        </a>
                      </li>
                    ))}
                  </ol>
                  {hits.isMore && (
                    <Button isBusy={hits.isReadingMore} onClick={hits.more} className="mt-4">
                      {words.more}
                    </Button>
                  )}
                </>
              );
            }}
          </Loaded>
        </Part>
      ) : (
        <Part
          title={filters.session === "" ? words.list : words.listOfOne}
          {...(filters.session === ""
            ? {}
            : { about: <Conversation sessionId={filters.session} /> })}
        >
          <Loaded found={runs}>
            {(data) =>
              data.length === 0 ? (
                <Empty sign="find" title={words.none}>
                  <p>{words.noneAbout}</p>
                </Empty>
              ) : (
                <>
                  {groupDays(data).map(({ day, runs: sameDay }) => (
                    <section key={day} aria-label={dayTitle(day, language)} className="mb-6">
                      <h3 className="mb-2 text-sm font-semibold text-secondary">
                        {dayTitle(day, language)}
                      </h3>
                      <ul className="space-y-2">
                        {sameDay.map((run) => (
                          <RunLine key={run.run_id} run={run} project={names[run.project_id]} />
                        ))}
                      </ul>
                    </section>
                  ))}
                  {runs.isMore && <p className="mb-2">{words.moreLeft}</p>}
                  {runs.isMore && (
                    <Button isBusy={runs.isReadingMore} onClick={runs.more}>
                      {words.more}
                    </Button>
                  )}
                </>
              )
            }
          </Loaded>
        </Part>
      )}
    </Page>
  );
}

/** The projects by their names. Two with the same name have their IDs beside it, and one that the address names is always there. */
function projectsIn(
  names: Readonly<Record<string, string>>,
  chosen: string,
): (readonly [id: string, name: string])[] {
  const all = Object.entries(chosen === "" ? names : { [chosen]: chosen, ...names });
  const isAlone = (name: string) => all.filter(([, other]) => other === name).length === 1;
  return all
    .map(([id, name]) => [id, oneLine(isAlone(name) ? name : `${name} (${id})`, 80)] as const)
    .sort(([, a], [, b]) => a.localeCompare(b));
}

/** One run of the list: its goal in a line, its project and its time, and how it ended in words and a sign. */
function RunLine({ run, project = run.project_id }: { run: Run; project: string | undefined }) {
  const usual = useWords();
  const format = useFormat();
  const { text, sign, tone } = endOfState(nowOf(run), usual);
  return (
    <li>
      <a
        {...linkTo(`/history/run/${encodeURIComponent(run.run_id)}`)}
        className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-md border border-control px-3 py-2 hover:bg-elevated"
      >
        <span className="min-w-0 max-w-prose wrap-anywhere">
          {oneLine(run.goal, 160)}
          <span className="block text-sm text-secondary">
            {run.conversation !== null && `${oneLine(run.conversation, 80)} · `}
            {oneLine(project, 80)} · {format.time(run.created_at)}
          </span>
        </span>
        <State sign={sign} tone={tone}>
          {text}
        </State>
      </a>
    </li>
  );
}

/** The heading of a day, in the language of the page and with the weekday. */
function dayTitle(day: string, language: string): string {
  const at = new Date(`${day}T12:00:00`);
  return at.toLocaleDateString(language === "el" ? "el-GR" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}
