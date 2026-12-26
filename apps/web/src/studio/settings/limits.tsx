/**
 * Limits (plan §14, J1): how much may work at once on this computer, as the hardware measure says it, and the budget of away mode. The
 * limits are kept to what the computer can hold; a measure that nobody made with this version of the system is said to be careful. The
 * budgets of the owner come from config/limits.json as the kernel reads it: each limit with what is used and held of it. A file that cannot
 * be read is said so in red, with its reason. It changes nothing.
 */
import type { BudgetRow, BudgetView, HardwareStatus } from "@harness/bff/wire";
import type { MethodResults } from "@harness/protocol";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { CommandLine, Fact, Facts, Notice, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Away = MethodResults["kernel.away_mode_status"];
type Kind = "runs" | "sandboxes" | "test_jobs" | "cron_jobs";
const KINDS: readonly Kind[] = ["runs", "sandboxes", "test_jobs", "cron_jobs"];

type Words = ReturnType<typeof useSettingsWords>;
type Format = ReturnType<typeof useFormat>;
const EXAMPLE = `{
  "day": { "max_cost_usd": 2 },
  "providers": { "local": { "max_tokens": 100000 } }
}`;

/** The name of a row: its scope, and the provider where the row is one. */
function scopeName(words: Words, one: BudgetRow): string {
  switch (one.scope) {
    case "turn":
      return words.limits.budget.scopes.turn;
    case "day":
      return words.limits.budget.scopes.day;
    case "month":
      return words.limits.budget.scopes.month;
    case "provider":
      return words.limits.budget.scopes.provider(one.name ?? "");
    case "every_other_provider":
      return words.limits.budget.scopes.other;
  }
}

/** What a number shows: its tokens and its money, each with its word. A missing number says what it is: no limit, or not measured. */
function amount(
  words: Words,
  format: Format,
  tokens: number | null,
  usd: number | null,
  isLimit: boolean,
): string {
  const parts = [
    tokens === null ? null : words.limits.budget.tokens(format.number(tokens)),
    usd === null ? null : format.money(usd),
  ].filter((part): part is string => part !== null);
  if (parts.length > 0) return parts.join(" · ");
  return isLimit ? words.limits.budget.noLimit : words.limits.budget.notMeasured;
}

/** Whether a row has no limit at all. What is left of a limit whose use nobody has read is not measured, and never "No limit". */
const hasNoLimit = (one: BudgetRow): boolean => one.limit_tokens === null && one.limit_usd === null;

export default function Limits(_: PageProps) {
  const words = useSettingsWords();
  const format = useFormat();
  // The name of the program comes from the server, as every page that names a command does.
  const { command } = useSigned();
  const hardware = useRead<HardwareStatus>("/hardware/status");
  const away = useRead<Away>("/away");
  const budget = useRead<BudgetView>("/budget");
  return (
    <Page title={words.limits.title} about={words.limits.about}>
      <Part title={words.limits.atOnce.title} about={words.limits.atOnce.about}>
        <Loaded found={hardware}>
          {(status) => (
            <div className="space-y-4">
              {status.limits.basis === "measured" ? (
                <State sign="check" tone="good">
                  {words.limits.atOnce.measured}
                </State>
              ) : (
                <State sign="warn" tone="bad">
                  {words.limits.atOnce.careful}
                </State>
              )}
              <Facts>
                {KINDS.map((kind) => (
                  <Fact key={kind} name={words.limits.atOnce.kinds[kind]}>
                    {words.limits.atOnce.kept(
                      format.number(status.limits[kind]),
                      format.number(status.at_once[kind]),
                    )}
                  </Fact>
                ))}
              </Facts>
              {status.is_damaged && (
                <Notice tone="warn" sign="ask" title={words.limits.atOnce.damaged} />
              )}
            </div>
          )}
        </Loaded>
      </Part>

      <Part title={words.limits.computer.title} about={words.limits.computer.about}>
        <Loaded found={hardware}>
          {(status) => (
            <Facts>
              <Fact name={words.limits.computer.free}>
                {status.free_bytes === null
                  ? words.limits.computer.notKnown
                  : format.gigabytes(status.free_bytes)}
              </Fact>
              <Fact name={words.limits.computer.measured}>
                {status.newest === null
                  ? words.limits.computer.never
                  : format.time(status.newest.recorded_at)}
              </Fact>
            </Facts>
          )}
        </Loaded>
      </Part>

      <Part title={words.limits.measure.title} about={words.limits.measure.about}>
        <CommandLine>{`${command} bench hardware`}</CommandLine>
      </Part>

      <Part title={words.limits.away.title} about={words.limits.away.about}>
        <Loaded found={away}>
          {(state) => (
            <Facts>
              <Fact name={words.limits.away.cost}>
                {state.max_cost_usd === null
                  ? words.limits.away.notSet
                  : format.money(state.max_cost_usd)}
              </Fact>
              <Fact name={words.limits.away.tokens}>
                {state.max_tokens === null
                  ? words.limits.away.notSet
                  : format.number(state.max_tokens)}
              </Fact>
            </Facts>
          )}
        </Loaded>
      </Part>

      <Part title={words.limits.budget.title} about={words.limits.budget.about}>
        <Loaded found={budget}>
          {(view) =>
            view.state === "unreadable" ? (
              <div className="space-y-3">
                <Notice tone="bad" sign="ask" title={words.limits.budget.unreadable} />
                <p className="break-all font-semibold text-fail">{exposed(view.reason ?? "")}</p>
                <p className="text-secondary">{words.limits.budget.fix}</p>
              </div>
            ) : (
              <div className="space-y-4">
                {view.rows.every(({ set_by }) => set_by === "default") && (
                  <Notice tone="warn" sign="ask" title={words.limits.budget.none} />
                )}
                <ul aria-label={words.limits.budget.title} className="space-y-3">
                  {view.rows.map((one) => (
                    <li
                      key={`${one.scope}-${one.name ?? ""}`}
                      className="rounded-md border border-subtle p-3"
                    >
                      <p className="font-semibold">
                        {scopeName(words, one)}{" "}
                        <span className="font-normal text-secondary">
                          {one.set_by === "owner"
                            ? words.limits.budget.inFile
                            : words.limits.budget.byDefault}
                        </span>
                      </p>
                      <Facts>
                        <Fact name={words.limits.budget.head.limit}>
                          {amount(words, format, one.limit_tokens, one.limit_usd, true)}
                        </Fact>
                        <Fact name={words.limits.budget.head.used}>
                          {amount(words, format, one.used_tokens, one.used_usd, false)}
                        </Fact>
                        <Fact name={words.limits.budget.head.held}>
                          {amount(words, format, one.held_tokens, null, false)}
                        </Fact>
                        <Fact name={words.limits.budget.head.left}>
                          {amount(words, format, one.left_tokens, one.left_usd, hasNoLimit(one))}
                        </Fact>
                      </Facts>
                      {one.scope === "turn" && (
                        <p className="text-secondary">{words.limits.budget.notCounted}</p>
                      )}
                      {one.unknown_price_calls !== null && one.unknown_price_calls > 0 && (
                        <p className="text-secondary">
                          {words.limits.budget.unknownPrice(format.number(one.unknown_price_calls))}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="space-y-2">
                  <p className="font-semibold">{words.limits.budget.file}</p>
                  <p className="text-secondary">{words.limits.budget.fileAbout}</p>
                  <p className="text-secondary">{words.limits.budget.example}</p>
                  <pre className="whitespace-pre-wrap break-words rounded-md border border-subtle p-3 text-sm">
                    {EXAMPLE}
                  </pre>
                </div>
                <div className="space-y-1">
                  <p className="font-semibold">{words.limits.budget.trials.title}</p>
                  <ul aria-label={words.limits.budget.trials.title} className="space-y-1">
                    {view.trials.map((one) => (
                      <li key={one.name}>
                        {words.limits.budget.trials.names[one.name] ?? one.name}:{" "}
                        {format.number(one.value)}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )
          }
        </Loaded>
      </Part>
    </Page>
  );
}
