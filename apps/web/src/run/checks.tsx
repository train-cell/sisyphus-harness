/** What proves the result: the checks that the harness runs itself, and the receipt at the end. */
import type { Receipt, Run } from "@harness/bff/wire";
import { useId } from "react";
import { useSigned } from "../api/session.ts";
import { type Format, useFormat } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { CommandLine, Fact, Facts, State } from "../ui/parts.tsx";
import { plain } from "../ui/text.ts";
import { useWords, type Words } from "../words/index.ts";
import { CheckOutput, CheckState } from "./activity.tsx";
import { FolderAsk } from "./folder-ask.tsx";
import { type End, endOf, yoursOf } from "./proof.ts";
import { sayingOf, waitsForFolder } from "./saying.ts";
import { nowOf, reasonOf } from "./states.ts";
import type { Checked, Timeline } from "./timeline.ts";

interface ChecksProps {
  readonly run: Run;
  /** Its program is gone. */
  readonly isLost: boolean;
  readonly timeline: Timeline;
}

export function Checks({ run, isLost, timeline }: ChecksProps) {
  const id = useId();
  const words = useWords();
  const format = useFormat();
  const { receipt, contract } = run;
  const wanted = contract.acceptance_checks;
  // The receipt has the last word. Before it there is one, the events say how it stands.
  const done = new Map<string, Pick<Checked, "name" | "outcome" | "detail" | "evidence">>(
    receipt === undefined
      ? timeline.checks.map((check) => [check.name, check])
      : receipt.checks.map(({ check_id, outcome, detail, evidence }) => [
          check_id,
          { name: check_id, outcome, detail: plain(detail), evidence: evidence ?? null },
        ]),
  );
  const yours = yoursOf(run);
  const names = [...new Set([...wanted.map(({ check_id }) => check_id), ...done.keys()])];
  const { project } = useSigned();
  // The page knows the folder of its own project only.
  const isAsked =
    project?.id === contract.project.project_id &&
    [...done.values()].some(({ detail }) => waitsForFolder(detail));
  return (
    <div className="space-y-6">
      <section aria-label={words.checks.title} className="space-y-3">
        <p className="text-sm text-secondary">{words.checks.about}</p>
        <ul className="space-y-3">
          {names.map((name) => {
            const check = done.get(name);
            const asked = wanted.find(({ check_id }) => check_id === name);
            if (yours.has(name))
              return (
                <li key={name} className="rounded-md border border-strong bg-surface p-3">
                  <p>
                    <State sign="ask" tone="quiet">
                      {words.checks.yours}
                    </State>
                  </p>
                  {asked !== undefined && (
                    <p className="text-sm text-secondary">{plain(asked.target)}</p>
                  )}
                </li>
              );
            return (
              <li key={name} className="rounded-md border border-strong bg-surface p-3">
                {check === undefined ? (
                  <p>
                    <span className="font-medium">{name}</span>{" "}
                    <State sign="clock" tone="quiet">
                      {words.checks.notYet}
                    </State>
                  </p>
                ) : (
                  <CheckState check={check} />
                )}
                {asked !== undefined && (
                  <p className="text-sm text-secondary">
                    {sayingOf(plain(asked.description), words, format)}
                    {!asked.required && ` (${words.checks.optional})`}
                  </p>
                )}
                {check !== undefined && check.detail !== "" && (
                  <p className="text-sm text-secondary">{sayingOf(check.detail, words, format)}</p>
                )}
                {check !== undefined && check.evidence !== null && (
                  <CheckOutput runId={run.run_id} handle={check.evidence} name={name} />
                )}
              </li>
            );
          })}
        </ul>
        {isAsked && <FolderAsk />}
      </section>
      <section aria-labelledby={id} className="space-y-3">
        <h3 id={id} className="font-semibold">
          {words.checks.receipt}
        </h3>
        {receipt === undefined ? (
          <p className="text-secondary">{words.checks.noReceipt}</p>
        ) : (
          <ReceiptView receipt={receipt} end={endOf(run, words)} />
        )}
      </section>
      <Next run={run} isLost={isLost} />
    </div>
  );
}

function ReceiptView({ receipt, end }: { receipt: Receipt; end: End }) {
  const words = useWords();
  const format = useFormat();
  const { command } = useSigned();
  const { terminal_state: state, state_reason, usage } = receipt;
  const reason = reasonOf({ state, state_reason, is_lost: false });
  const ms = Date.parse(receipt.finished_utc) - Date.parse(receipt.started_utc);
  return (
    <div className="space-y-3 rounded-md border border-strong bg-surface p-4">
      <p className="font-semibold">
        <State sign={end.sign} tone={end.tone}>
          {end.text}
          {reason !== null && ` – ${words.reasons[reason] ?? reason.replaceAll("_", " ")}`}
        </State>
      </p>
      {receipt.outstanding_effects.length > 0 && (
        <div className="text-warn">
          <p className="flex items-baseline gap-2 font-medium">
            <Icon sign="warn" className="translate-y-[0.15em]" />
            {words.checks.unknownEffects}
          </p>
          <ul className="list-disc ps-8">
            {receipt.outstanding_effects.map(({ effect_id, kind, target }) => (
              <li key={effect_id}>
                {kind.replaceAll("_", " ")} <code>{plain(target)}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Facts>
        <Fact name={words.checks.took}>{format.duration(ms)}</Fact>
        <Fact name={words.checks.used}>{usageText(usage, words, format)}</Fact>
        {receipt.approvals.length > 0 && (
          <Fact name={words.details.answers}>
            {words.checks.approvals(receipt.approvals.length)}
          </Fact>
        )}
      </Facts>
      {receipt.corrections.length > 0 && (
        <div>
          <p className="text-sm text-muted">{words.checks.corrections}</p>
          <ul className="list-disc ps-6">
            {receipt.corrections.map((one, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a receipt never changes, and somebody can say the same thing twice
              <li key={index}>{plain(one)}</li>
            ))}
          </ul>
        </div>
      )}
      {receipt.rollback_available && (
        <div className="space-y-1">
          <p className="text-sm text-muted">{words.checks.wayBack}</p>
          <CommandLine>{`${command} rewind ${receipt.run_id}`}</CommandLine>
        </div>
      )}
    </div>
  );
}

/** What is not known is called unknown, never zero. */
function usageText(usage: Receipt["usage"], words: Words, format: Format): string {
  const {
    input_uncached_tokens: fresh,
    input_cached_tokens: cached,
    output_tokens,
    cost_usd,
  } = usage;
  const tokens =
    fresh === null || output_tokens === null
      ? words.checks.unknownTokens
      : words.checks.readWritten(
          format.number(fresh + (cached ?? 0)),
          format.number(output_tokens),
        );
  const cost =
    usage.cost_source === "local_unpriced"
      ? words.checks.free
      : cost_usd === null
        ? words.checks.unknownCost
        : format.money(cost_usd);
  return `${tokens} · ${cost}`;
}

/** Each state has a next step, and what this page cannot do has a line for the terminal. */
function Next({ run, isLost }: { run: Run; isLost: boolean }) {
  const id = useId();
  const words = useWords();
  const { command } = useSigned();
  const { run_id, receipt, contract } = run;
  const state = nowOf({ ...run, is_lost: isLost });
  const { succeeded, succeededApart } = words.next;
  const next =
    receipt !== undefined
      ? state === "succeeded"
        ? ([contract.mode === "worktree" ? succeededApart : succeeded, `review ${run_id}`] as const)
        : ([words.next.ended, `inspect ${run_id}`] as const)
      : state === "gone"
        ? ([words.next.gone, `resume ${run_id}`] as const)
        : state === "waiting_input" || state === "paused" || state === "reconciling"
          ? ([words.next[state], `resume ${run_id}`] as const)
          : null;
  if (next === null) return null;
  const [text, line] = next;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="font-semibold">
        {words.next.title}
      </h3>
      <p className="text-secondary">{text}</p>
      <CommandLine>{`${command} ${line}`}</CommandLine>
    </section>
  );
}
