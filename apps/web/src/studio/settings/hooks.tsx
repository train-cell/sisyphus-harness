/**
 * Hooks (plan §12, H9, §14): the small programs that look at each step of a run. The page shows which are there, at which step each one
 * runs, in what state, and what it said lately. It starts none of them and approves none: approving and withdrawing stay with the terminal.
 */
import type { SiteHook, SiteHookRun, SiteHooks } from "@harness/bff/wire";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { linkTo } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { CommandLine, Fact, Facts, State } from "../../ui/parts.tsx";
import { exposed, exposedName, spokenIn } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

const SIGN = { off: "dot", ready: "check", blocked: "ask", broken: "warn" } as const;
const TONE = { off: "quiet", ready: "good", blocked: "warn", broken: "bad" } as const;
const SAID_NOTHING = { sign: "warn", tone: "bad" } as const;
/** What counted for the step. */
const COUNTED = {
  allow: { sign: "check", tone: "good" },
  ask: { sign: "ask", tone: "warn" },
  deny: { sign: "skip", tone: "bad" },
} as const;

export default function Hooks(_: PageProps) {
  const words = useSettingsWords();
  const found = useRead<SiteHooks>("/hooks");
  return (
    <Page title={words.hooks.title} about={words.hooks.about}>
      <Loaded found={found}>
        {(view) => (
          <>
            <Part title={words.hooks.switchTitle}>
              <Facts>
                <Fact name={words.hooks.switch}>
                  {view.is_on ? words.hooks.on : words.hooks.off}
                </Fact>
                <Fact name={words.common.defaultLabel}>{words.hooks.defaultText}</Fact>
                <Fact name={words.common.costLabel}>{words.hooks.cost}</Fact>
                <Fact name={words.common.backLabel}>{words.hooks.back}</Fact>
              </Facts>
            </Part>
            <Part title={words.hooks.list} about={words.hooks.startsNone}>
              {view.hooks.length === 0 ? (
                <p className="text-secondary">{words.hooks.none}</p>
              ) : (
                <ul className="space-y-3">
                  {view.hooks.map((hook) => (
                    <HookRow key={hook.hook_id} hook={hook} />
                  ))}
                </ul>
              )}
            </Part>
          </>
        )}
      </Loaded>
    </Page>
  );
}

function HookRow({ hook }: { hook: SiteHook }) {
  const words = useSettingsWords();
  // The name of the program comes from the server, as every page that names a command does.
  const { command } = useSigned();
  const name = exposedName(hook.hook_id);
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold">{name}</p>
      <p>
        <State sign={SIGN[hook.state]} tone={TONE[hook.state]}>
          {words.hooks.states[hook.state] ?? exposed(hook.state)}
        </State>
      </p>
      <Facts>
        {/* Without an event its file was not read, so nobody knows what kind it is either. */}
        <Fact name={words.hooks.runsAt}>
          {hook.event === null ? words.common.notRead : <code>{exposed(hook.event)}</code>}
        </Fact>
        <Fact name={words.hooks.kind}>
          {hook.event === null
            ? words.common.notRead
            : hook.security
              ? words.hooks.security
              : words.hooks.notSecurity}
        </Fact>
      </Facts>
      {hook.problem !== null && (
        <p>
          <span className="font-semibold">{words.hooks.problem}:</span>{" "}
          <span lang="en">{exposed(hook.problem)}</span>
        </p>
      )}
      {(hook.state === "off" || hook.state === "blocked") && (
        <div className="space-y-2">
          <p>{hook.state === "off" ? words.hooks.approve : words.hooks.approveAgain}</p>
          <CommandLine>{`${command} hooks approve ${hook.hook_id}`}</CommandLine>
        </div>
      )}
      <div className="space-y-2">
        <p className="font-medium">{words.hooks.lately}</p>
        {hook.lately.length === 0 ? (
          <p className="text-secondary">{words.hooks.latelyNone}</p>
        ) : (
          <ol aria-label={words.hooks.latelyOf(name)} className="space-y-3">
            {hook.lately.map((run, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two calls of one task can end in the same moment, and a run of a hook has no name of its own
              <SaidRow key={at} run={run} />
            ))}
          </ol>
        )}
      </div>
    </li>
  );
}

/** One run of a hook: how it ended, when and in which task, and the first lines of what it said, in the language in which it said them. */
function SaidRow({ run }: { run: SiteHookRun }) {
  const { hooks } = useSettingsWords();
  const format = useFormat();
  const { sign, tone } = run.status === "ok" ? COUNTED[run.verdict] : SAID_NOTHING;
  const isStopped = run.verdict === "deny" && run.decision !== "deny";
  return (
    <li className="space-y-1 border-l border-subtle pl-3">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <State sign={sign} tone={tone}>
          {run.decision === null || run.status !== "ok"
            ? hooks.ends[run.status]
            : hooks.decided[run.decision]}
          {isStopped && ` ${hooks.stopped}`}
        </State>
        <a
          {...linkTo(`/history/run/${encodeURIComponent(run.run_id)}`)}
          className="underline underline-offset-4"
        >
          <span className="sr-only">{hooks.inRun} </span>
          {format.time(run.at)}
        </a>
      </p>
      {run.said !== null && (
        <p lang={spokenIn(run.said)} className="whitespace-pre-line break-words">
          {exposed(run.said)}
          {run.is_cut && " …"}
        </p>
      )}
      {run.said === null && run.decision !== null && (
        <p className="text-secondary">{hooks.notKept}</p>
      )}
    </li>
  );
}
