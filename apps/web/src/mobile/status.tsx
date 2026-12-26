/**
 * What the computer says about itself, read only: the server, away mode, the kill switch, memory and graphics, and the next scheduled
 * jobs. Changing any of these stays at the computer, so this page has no button for it.
 */
import type { HardwareStatus, Health } from "@harness/bff/wire";
import type { ReactNode } from "react";
import { statusOf } from "./api.ts";
import { useLive } from "./context.ts";
import { usePolled } from "./poll.ts";

/** Only the fields that this page shows. The full answers are in the reference of the API. */
interface AwayView {
  readonly is_on: boolean;
}
interface SwitchesView {
  readonly evolution_enabled: boolean;
  readonly growth_enabled: boolean;
}
interface CronView {
  readonly items: readonly unknown[];
}

const EVERY_MS = 15_000;

export function Status() {
  const { words } = useLive();
  const health = usePolled<Health>("/health", EVERY_MS);
  const away = usePolled<AwayView>("/away", EVERY_MS);
  const kill = usePolled<SwitchesView>("/killswitch", EVERY_MS);
  const hardware = usePolled<HardwareStatus>("/hardware/status", EVERY_MS);
  const cron = usePolled<CronView>("/cron", EVERY_MS);
  const channel = usePolled<unknown>("/gateways/whatsapp/status", EVERY_MS);

  return (
    <section aria-labelledby="status-title" className="body" style={{ padding: 0 }}>
      <h2 id="status-title">{words.statusTitle}</h2>

      <Block label={words.statusServer}>
        {health.data !== undefined ? (
          <p className="ok">{words.statusRunning}</p>
        ) : (
          <Waiting poll={health} />
        )}
      </Block>

      <Block label={words.statusAway}>
        {away.data !== undefined ? (
          <p>{away.data.is_on ? words.statusOn : words.statusOff}</p>
        ) : (
          <Waiting poll={away} />
        )}
      </Block>

      <Block label={words.statusKill}>
        {kill.data !== undefined ? (
          <p>
            {kill.data.evolution_enabled && kill.data.growth_enabled
              ? words.statusSwitchesOn
              : words.statusSwitchesOff}
          </p>
        ) : (
          <Waiting poll={kill} />
        )}
        <p className="help">{words.statusReadOnly}</p>
      </Block>

      <Block label={words.statusHardware}>
        {hardware.data !== undefined ? (
          <p>
            {hardware.data.free_bytes === null
              ? "—"
              : `${(hardware.data.free_bytes / 1_000_000_000).toFixed(1)} GB`}
          </p>
        ) : (
          <Waiting poll={hardware} />
        )}
      </Block>

      <Block label={words.statusCron}>
        {cron.data !== undefined ? (
          cron.data.items.length === 0 ? (
            <p>{words.statusNone}</p>
          ) : (
            <p>{cron.data.items.length}</p>
          )
        ) : (
          <Waiting poll={cron} />
        )}
      </Block>

      <Block label={words.statusChannel}>
        {channel.failure !== undefined && statusOf(channel.failure) === 501 ? (
          <p className="note">{words.statusUnavailable}</p>
        ) : channel.failure !== undefined ? (
          <p className="fail">{words.statusFailed}</p>
        ) : channel.data !== undefined ? (
          <p>{words.statusRunning}</p>
        ) : (
          <Waiting poll={channel} />
        )}
      </Block>
    </section>
  );
}

function Block({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="card">
      <h3 style={{ margin: 0, fontSize: "1rem" }}>{label}</h3>
      {children}
    </div>
  );
}

function Waiting({ poll }: { readonly poll: { readonly failure: unknown } }) {
  const { words } = useLive();
  return poll.failure === undefined ? (
    <p className="note" role="status">
      {words.statusLoading}
    </p>
  ) : (
    <p className="fail">{words.statusFailed}</p>
  );
}
