/**
 * What the computer says about itself (plan H15): the server, away mode, the kill switch, memory and graphics, the models that answer, the next
 * jobs and the channel. A phone that may act switches away mode here (§13). Changing any other of these stays at the computer, so this page has
 * no button for it. A number that nobody has measured is said so, and never shown as 0.
 */
import type { PhoneStatus } from "@harness/bff/wire";
import type { ReactNode } from "react";
import { exposed } from "../ui/text.ts";
import { AwaySwitch } from "./away.tsx";
import { timeIn, useLive } from "./context.ts";
import { State } from "./icons.tsx";
import { usePolled, whyNotRead } from "./poll.ts";

const EVERY_MS = 15_000;
const GIGABYTE = 1_073_741_824;

export function Status() {
  const { words, language } = useLive();
  const { data, failure, reload } = usePolled<PhoneStatus>("/mobile/status", EVERY_MS);
  const measured = (percent: number | null, say: (percent: number) => string): string =>
    percent === null ? words.statusNotMeasured : say(Math.round(percent));

  return (
    <section aria-labelledby="status-title" className="stack">
      <h2 id="status-title">{words.statusTitle}</h2>
      <Block label={words.statusServer}>
        {failure !== undefined ? (
          <State sign="fail" role="alert">
            {whyNotRead(failure, words)}
          </State>
        ) : data === undefined ? (
          <State sign="wait" role="status">
            {words.statusLoading}
          </State>
        ) : (
          <State sign="ok">{words.statusAnswers}</State>
        )}
      </Block>
      {data === undefined ? null : (
        <>
          <Part label={words.statusAway} of={data.away}>
            {(away) => (
              <>
                <State sign={away.is_on ? "ok" : "off"}>
                  {away.is_on && away.until_utc !== null
                    ? `${words.statusOn}, ${words.statusUntil(timeIn(language, away.until_utc))}`
                    : away.is_on
                      ? words.statusOn
                      : words.statusOff}
                </State>
                <AwaySwitch away={away} hasProgram={data.program !== false} onDone={reload} />
              </>
            )}
          </Part>
          <Part label={words.statusKill} of={data.switches} help={words.statusReadOnly}>
            {({ evolution_enabled, growth_enabled }) => (
              <State sign={evolution_enabled || growth_enabled ? "ok" : "off"}>
                {
                  words.statusSwitches[
                    evolution_enabled
                      ? growth_enabled
                        ? "both"
                        : "evolution"
                      : growth_enabled
                        ? "growth"
                        : "none"
                  ]
                }
              </State>
            )}
          </Part>
          <Part label={words.statusMemory} of={data.machine}>
            {({ memory_free_percent, memory_total_bytes }) => (
              <p>
                {measured(memory_free_percent, words.statusMemoryFree)}
                {memory_total_bytes === null
                  ? ""
                  : ` ${words.statusMemoryOf((memory_total_bytes / GIGABYTE).toFixed(0))}`}
              </p>
            )}
          </Part>
          <Part label={words.statusGpu} of={data.machine}>
            {({ gpu_busy_percent }) => <p>{measured(gpu_busy_percent, words.statusBusy)}</p>}
          </Part>
          <Part label={words.statusModels} of={data.models}>
            {(models) =>
              models.length === 0 ? (
                <p className="note">{words.statusNoModel}</p>
              ) : (
                <ul className="plain">
                  {models.map((name) => (
                    <li key={name}>{exposed(name)}</li>
                  ))}
                </ul>
              )
            }
          </Part>
          <Part label={words.statusLoaded} of={data.loaded}>
            {(loaded) =>
              loaded.length === 0 ? (
                <p className="note">{words.statusNoneLoaded}</p>
              ) : (
                <ul className="plain">
                  {loaded.map((name) => (
                    <li key={name}>{exposed(name)}</li>
                  ))}
                </ul>
              )
            }
          </Part>
          <Part label={words.statusCron} of={data.jobs}>
            {({ next, more }) =>
              next.length === 0 ? (
                <p className="note">{words.statusNone}</p>
              ) : (
                <>
                  <ul className="plain">
                    {next.map(({ name, next_utc }) => (
                      <li key={name}>
                        {exposed(name)}{" "}
                        <span className="help">
                          {next_utc === null ? words.statusNoTime : timeIn(language, next_utc)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {more ? <p className="help">{words.statusMoreJobs}</p> : null}
                  {data.program === false ? (
                    <State sign="warn">{words.statusNoProgram}</State>
                  ) : null}
                </>
              )
            }
          </Part>
          <Part label={words.statusChannel} of={data.channel}>
            {(channel) => (
              <State sign={channel === "connected" ? "ok" : channel === "off" ? "off" : "warn"}>
                {words.channels[channel]}
              </State>
            )}
          </Part>
        </>
      )}
    </section>
  );
}

/** One part of the status. Null: the computer could not read this part now, and says so of it alone. */
function Part<T>({
  label,
  of,
  help,
  children,
}: {
  readonly label: string;
  readonly of: T | null;
  readonly help?: string;
  readonly children: (value: T) => ReactNode;
}) {
  const { words } = useLive();
  return (
    <Block label={label}>
      {of === null ? <State sign="warn">{words.statusFailed}</State> : children(of)}
      {help === undefined ? null : <p className="help">{help}</p>}
    </Block>
  );
}

function Block({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="card">
      <h3>{label}</h3>
      {children}
    </div>
  );
}
