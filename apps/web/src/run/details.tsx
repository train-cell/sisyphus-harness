/** The contract of the run, and what it did outside of its own record. */
import type { RunView } from "@harness/bff/wire";
import { useId } from "react";
import { useSigned } from "../api/session.ts";
import { useFormat } from "../ui/format.ts";
import { CommandLine, Fact, Facts, State } from "../ui/parts.tsx";
import { Prose } from "../ui/safe-text.tsx";
import { plain } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import type { Spent } from "./timeline.ts";

export function Details({ view, spent }: { view: RunView; spent: Spent }) {
  const words = useWords();
  const format = useFormat();
  const { command } = useSigned();
  const id = useId();
  const { run, effects, approvals } = view;
  const { contract } = run;
  const { privacy, caps, project } = contract;
  const [mode, about] = words.modes[contract.mode];
  const of = (used: string, limit: string | null) =>
    `${used} / ${limit === null ? words.strip.noLimit : limit}`;
  return (
    <div className="space-y-6">
      <Facts>
        <Fact name={words.details.task}>
          <Prose text={contract.goal} most={12} />
        </Fact>
        <Fact name={words.strip.project}>
          {plain(project.display_name)}
          <br />
          <span className="font-mono text-sm text-secondary">{plain(project.root)}</span>
        </Fact>
        <Fact name={words.details.may}>
          {mode}. {about}
        </Fact>
        <Fact name={words.details.scope}>
          {contract.editable_scope
            .map((one) => (one === "." ? words.question.wholeProject : plain(one)))
            .join(", ") || words.question.nothing}
        </Fact>
        <Fact name={words.details.tools}>{contract.tool_classes.join(", ")}</Fact>
        <Fact name={words.details.models}>
          {privacy.local_only ? words.details.local : privacy.allowed_providers.join(", ")}
        </Fact>
        <Fact name={words.details.limits}>
          <ul>
            <li>
              {of(
                words.strip.turns(spent.turns),
                caps.max_turns === undefined ? null : format.number(caps.max_turns),
              )}
            </li>
            <li>
              {spent.isCounted ? "" : `${words.strip.about} `}
              {of(
                words.strip.tokens(format.number(spent.tokens)),
                caps.max_tokens === undefined ? null : format.number(caps.max_tokens),
              )}
            </li>
            {caps.max_cost_usd !== undefined && (
              <li>
                {of(
                  spent.isCostKnown ? format.money(spent.cost) : words.checks.unknownCost,
                  format.money(caps.max_cost_usd),
                )}
              </li>
            )}
          </ul>
        </Fact>
        {contract.base_revision !== null && (
          <Fact name={words.details.commit}>
            <code>{contract.base_revision.slice(0, 12)}</code>
          </Fact>
        )}
        <Fact name={words.details.begun}>{format.time(run.created_at)}</Fact>
        <Fact name={words.details.run}>
          <code>{run.run_id}</code>
        </Fact>
        <Fact name={words.details.terminal}>
          <CommandLine>{`${command} watch ${run.run_id}`}</CommandLine>
        </Fact>
      </Facts>
      <section aria-labelledby={`${id}-answers`} className="space-y-2">
        <h3 id={`${id}-answers`} className="font-semibold">
          {words.details.answers}
        </h3>
        {approvals.answers.length === 0 && (
          <p className="text-secondary">{words.details.noAnswers}</p>
        )}
        <ul className="space-y-2">
          {approvals.answers.map(({ approval_id, summary, status, surface }) => (
            <li key={approval_id}>
              <State
                sign={status === "approved" ? "check" : status === "denied" ? "cross" : "clock"}
                tone="quiet"
              >
                {words.statuses[status] ?? status}
                {surface !== null && ` (${words.surfaces[surface] ?? words.elsewhere})`}
              </State>
              <p className="font-mono text-sm text-secondary">{plain(words.askedAbout(summary))}</p>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby={`${id}-effects`} className="space-y-2">
        <h3 id={`${id}-effects`} className="font-semibold">
          {words.details.effects}
        </h3>
        {effects.length === 0 && <p className="text-secondary">{words.details.noEffects}</p>}
        <ul className="space-y-2">
          {effects.map(({ effect_id, kind, target, state }) => (
            <li key={effect_id}>
              <State
                sign={state === "unknown" ? "warn" : state === "confirmed" ? "check" : "dot"}
                tone={state === "unknown" ? "warn" : "quiet"}
              >
                {kind.replaceAll("_", " ")}: {words.details.effect[state] ?? state}
              </State>
              <p className="font-mono text-sm text-secondary">{plain(target)}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
