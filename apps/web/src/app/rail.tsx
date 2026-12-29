/** The pages at the side: the areas, the pages of the one that is open, and the newest runs (plan H13 "Desktop layout"). */
import type { RunList } from "@harness/bff/wire";
import { useAsking, useOpenApprovals } from "../api/approvals.ts";
import { useRead } from "../api/read.ts";
import { STATES, stateOf } from "../run/states.ts";
import { linkTo, runPath, usePath } from "../ui/address.ts";
import { Icon } from "../ui/icons.tsx";
import { useLayout } from "../ui/layout.ts";
import { oneLine } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { useStudioPages } from "./organs.ts";
import { AREAS, type Area, type PageEntry, pageAt } from "./page-entry.ts";
import { keysOf } from "./shortcuts.ts";
import { useFrameWords } from "./words.ts";

const SHOWN_RUNS = 12;
/** More than are shown, because helpers are among them. */
const ASKED_RUNS = 50;
const LOOK_AGAIN_MS = 5_000;

export function Rail({ isOpen, onGone }: { isOpen: boolean; onGone?: () => void }) {
  const words = useFrameWords();
  const path = usePath();
  const pages = useStudioPages();
  const here = pageAt(path, pages);
  return (
    <nav aria-label={words.studio} className="space-y-6">
      <ul className="space-y-1">
        {AREAS.flatMap((area, at) => {
          const first = pages.find((page) => page.area === area);
          if (first === undefined) return [];
          return [
            <li key={area}>
              <AreaLink
                area={area}
                first={first}
                number={at + 1}
                isOpen={isOpen}
                isHere={here?.page.area === area || (area === "work" && path.startsWith("/runs/"))}
                isThis={path === first.path}
                {...(onGone === undefined ? {} : { onGone })}
              />
              {isOpen && here?.page.area === area && (
                <SubPages area={area} here={here.page} {...(onGone ? { onGone } : {})} />
              )}
            </li>,
          ];
        })}
      </ul>
      {isOpen && <Runs path={path} {...(onGone === undefined ? {} : { onGone })} />}
    </nav>
  );
}

function AreaLink({
  area,
  first,
  number,
  isOpen,
  isHere,
  isThis,
  onGone,
}: {
  area: Area;
  first: PageEntry;
  number: number;
  isOpen: boolean;
  isHere: boolean;
  isThis: boolean;
  onGone?: () => void;
}) {
  const words = useFrameWords();
  const name = words.areas[area];
  const keys = keysOf(number);
  return (
    <a
      {...linkTo(first.path, onGone)}
      aria-current={isThis ? "page" : undefined}
      title={isOpen ? undefined : `${name} (${keys.shown})`}
      aria-keyshortcuts={keys.spoken}
      className={`relative flex min-h-10 items-center gap-3 rounded-md px-3 hover:bg-elevated ${isHere ? "bg-elevated font-semibold text-primary" : "text-secondary hover:text-primary"}`}
    >
      <Icon sign={first.sign} className={isHere ? "text-amber" : ""} />
      <span className={isOpen ? "min-w-0 flex-1" : "sr-only"}>{name}</span>
      {area === "review" && <Waiting isOpen={isOpen} />}
      {isOpen && (
        <span aria-hidden="true" className="text-xs font-normal text-muted">
          {keys.shown}
        </span>
      )}
    </a>
  );
}

/** How many questions wait. The words say it, and not only the number or its color. */
function Waiting({ isOpen }: { isOpen: boolean }) {
  const words = useFrameWords();
  const { data } = useOpenApprovals();
  const n = data?.questions.length ?? 0;
  if (n === 0) return null;
  return (
    <span
      className={`rounded-full bg-amber px-1.5 text-xs font-semibold text-on-amber tabular-nums ${isOpen ? "" : "absolute end-1 top-1"}`}
    >
      <span aria-hidden="true">{n}</span>
      <span className="sr-only">{words.waiting(n)}</span>
    </span>
  );
}

function SubPages({ area, here, onGone }: { area: Area; here: PageEntry; onGone?: () => void }) {
  const { language } = useLayout();
  const pages = useStudioPages().filter((page) => page.area === area);
  if (pages.length < 2) return null;
  return (
    <ul className="my-1 ms-5 space-y-0.5 border-s border-subtle ps-2">
      {pages.map((page) => (
        <li key={page.path}>
          <a
            {...linkTo(page.path, onGone)}
            aria-current={page === here ? "page" : undefined}
            className={`flex min-h-8 items-center rounded px-2 text-sm hover:bg-elevated ${page === here ? "font-semibold text-amber" : "text-secondary hover:text-primary"}`}
          >
            {page.title[language]}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** The newest runs under their projects, so that somebody who comes back finds them with one press. */
function Runs({ path, onGone }: { path: string; onGone?: () => void }) {
  const words = useFrameWords();
  const { states } = useWords();
  const asking = useAsking();
  const { data } = useRead<RunList>(`/runs?limit=${ASKED_RUNS}&origin_id=user`, {
    every: LOOK_AGAIN_MS,
  });
  if (data === undefined) return null;
  // A helper stands in the run that has asked for it, and not beside it.
  const own = data.runs.filter((run) => run.parent_run_id === null).slice(0, SHOWN_RUNS);
  const projects = Map.groupBy(own, (run) => run.project_id);
  return (
    <section aria-label={words.runs} className="space-y-3 px-1">
      <h2 className="px-2 text-sm font-semibold text-secondary">{words.runs}</h2>
      {own.length === 0 && <p className="px-2 text-sm text-muted">{words.noRuns}</p>}
      {[...projects].map(([project, runs]) => (
        <div key={project}>
          <h3 className="mb-0.5 px-2 text-xs text-muted">
            {oneLine(data.projects[project] ?? project, 60)}
          </h3>
          <ul className="space-y-0.5">
            {runs.map((run) => {
              const { run_id, goal } = run;
              const state = stateOf(run, asking);
              const [sign, tone] = STATES[state] ?? (["dot", "quiet"] as const);
              const isHere = path === runPath(run_id);
              return (
                <li key={run_id}>
                  <a
                    {...linkTo(runPath(run_id), onGone)}
                    aria-current={isHere ? "page" : undefined}
                    className={`flex min-h-8 items-start gap-2 rounded px-2 py-1 text-sm hover:bg-elevated ${isHere ? "bg-elevated text-primary" : "text-secondary hover:text-primary"}`}
                  >
                    <Icon sign={sign} className={`mt-1 ${SIGN_COLORS[tone]}`} />
                    <span className="sr-only">{states[state] ?? state}: </span>
                    <span className="line-clamp-2 min-w-0">{oneLine(goal, 120)}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

const SIGN_COLORS = {
  good: "text-pass",
  warn: "text-warn",
  bad: "text-fail",
  quiet: "text-muted",
} as const;
