/**
 * Limits (plan §14, J1): how much may work at once on this computer, as the hardware measure says it, and the budget of away mode. The
 * limits are kept to what the computer can hold; a measure that nobody made with this version of the system is said to be careful. The
 * budgets per turn, per day and per month are not on the server yet, and the page says so. It changes nothing.
 */
import type { HardwareStatus } from "@harness/bff/wire";
import type { MethodResults } from "@harness/protocol";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { CommandLine, Fact, Facts, Notice, State } from "../../ui/parts.tsx";
import { useSettingsWords } from "./words.ts";

type Away = MethodResults["kernel.away_mode_status"];
type Kind = "runs" | "sandboxes" | "test_jobs" | "cron_jobs";
const KINDS: readonly Kind[] = ["runs", "sandboxes", "test_jobs", "cron_jobs"];

export default function Limits(_: PageProps) {
  const words = useSettingsWords();
  const format = useFormat();
  // The name of the program comes from the server, as every page that names a command does.
  const { command } = useSigned();
  const hardware = useRead<HardwareStatus>("/hardware/status");
  const away = useRead<Away>("/away");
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

      <Part title={words.limits.notOnServer.title} about={words.limits.notOnServer.about}>
        <Notice tone="quiet" sign="skip" title={words.limits.notOnServer.text} />
      </Part>
    </Page>
  );
}
