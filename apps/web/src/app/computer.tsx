/**
 * How this computer is at the moment (plan H13 "A hardware monitor opens on demand"): what is full, what works, and what background work waits
 * for. It asks only while somebody looks, because the answer costs the computer something as well.
 */
import {
  type BudgetView,
  evolutionPausesOf,
  type HardwareStatus,
  type ModelNow,
  type ModelsNow,
  type ProviderNow,
} from "@harness/bff/wire";
import type { ReactNode } from "react";
import { create } from "zustand";
import { useRead } from "../api/read.ts";
import { Dialog } from "../ui/dialog.tsx";
import { useFormat } from "../ui/format.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Button, Fact, Facts, State, type Tone } from "../ui/parts.tsx";
import { useFrameWords } from "./words.ts";

const LOOK_AGAIN_MS = 2_000;

export const useComputer = create<{
  readonly isOpen: boolean;
  readonly show: (is: boolean) => void;
}>()((set) => ({ isOpen: false, show: (isOpen) => set({ isOpen }) }));

export function ComputerButton({ isShort }: { isShort: boolean }) {
  const { computer: words } = useFrameWords();
  const show = useComputer((all) => all.show);
  return (
    <Button isSmall look="quiet" sign="computer" title={words.title} onClick={() => show(true)}>
      <span className={isShort ? "sr-only" : ""}>{words.title}</span>
    </Button>
  );
}

export function Computer() {
  const { computer: words } = useFrameWords();
  const { isOpen, show } = useComputer();
  return (
    <Dialog isOpen={isOpen} onClose={() => show(false)} title={words.title}>
      <Now />
      <Button onClick={() => show(false)}>{words.close}</Button>
    </Dialog>
  );
}

const LEVELS: Readonly<Record<string, Tone>> = { normal: "good", warning: "warn", critical: "bad" };

function Now() {
  const { computer: words } = useFrameWords();
  const format = useFormat();
  const found = useRead<HardwareStatus>("/hardware/status", { every: LOOK_AGAIN_MS });
  // The money of the month is asked once when the monitor opens: it changes only when somebody spends.
  const budget = useRead<BudgetView>("/budget");
  const month = budget.data?.rows.find(({ scope, name }) => scope === "month" && name === null);
  const level = (one: string | null): ReactNode =>
    one === null ? (
      words.notKnown
    ) : (
      <State sign={one === "normal" ? "check" : "warn"} tone={LEVELS[one] ?? "quiet"}>
        {words.levels[one] ?? one}
      </State>
    );
  const share = (percent: number | null, text: (percent: string) => string): string =>
    percent === null ? words.notKnown : text(format.percent(percent / 100));
  return (
    <Loaded found={found}>
      {({ machine, limits, at_once, free_bytes, models }) => (
        <>
          <Paused
            why={evolutionPausesOf(
              machine.background_waits_for,
              month === undefined ? null : { limit_usd: month.limit_usd, left_usd: month.left_usd },
            )}
          />
          <Facts>
            <Fact name={words.memory}>
              {level(machine.memory)}
              <br />
              {share(machine.memory_free_percent, words.free)}
              {machine.memory_total_bytes !== null &&
                ` · ${words.of(format.gigabytes(machine.memory_total_bytes))}`}
            </Fact>
            <Fact name={words.gpu}>{share(machine.gpu_busy_percent, words.busy)}</Fact>
            <Fact name={words.processors}>
              {share(
                machine.load_per_core === null ? null : 100 * machine.load_per_core,
                words.asked,
              )}
            </Fact>
            <Fact name={words.heat}>{level(machine.heat)}</Fact>
            <Fact name={words.power}>
              {words.powers[machine.power]}
              {machine.battery_percent !== null &&
                ` · ${format.percent(machine.battery_percent / 100)}`}
            </Fact>
            <Fact name={words.disk}>
              {free_bytes === null ? words.notKnown : words.free(format.gigabytes(free_bytes))}
            </Fact>
            <Fact name={words.runs}>
              {words.atWork(machine.foreground_runs, limits.runs)}
              {limits.basis === "careful" && (
                <>
                  <br />
                  <span className="text-sm text-muted">{words.careful}</span>
                </>
              )}
            </Fact>
            <Fact name={words.background}>
              {machine.background_waits_for.length === 0 ? (
                <State sign="check" tone="good">
                  {words.mayRun(at_once.cron_jobs)}
                </State>
              ) : (
                <State sign="pause" tone="warn">
                  {words.waits(
                    machine.background_waits_for.map((why) => words.reasons[why]).join(", "),
                  )}
                </State>
              )}
            </Fact>
          </Facts>
          <Models models={models} />
        </>
      )}
    </Loaded>
  );
}

/** The mark of a pause, with each reason that holds now. Nothing is shown while nothing holds. */
function Paused({ why }: { readonly why: readonly string[] }) {
  const { computer: words } = useFrameWords();
  if (why.length === 0) return null;
  const reasons = why.map((one) => words.reasons[one] ?? one).join(", ");
  return (
    <State sign="pause" tone="warn">
      {words.paused(reasons)}
    </State>
  );
}

/** Each model that the owner has set up: what its server has in memory, and how fast it was last. */
function Models({ models }: { readonly models: ModelsNow | null }) {
  const { computer: words } = useFrameWords();
  if (models === null) return null;
  return (
    <section aria-labelledby="computer-models">
      <h3 id="computer-models">{words.models}</h3>
      {models.providers.length === 0 && <p>{words.noModels}</p>}
      <ul>
        {models.providers.map((provider) => (
          <li key={provider.provider_id}>
            <Provider provider={provider} now={models.read_at} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Provider({ provider, now }: { readonly provider: ProviderNow; readonly now: number }) {
  const { computer: words } = useFrameWords();
  const format = useFormat();
  const { loaded } = provider;
  return (
    <>
      <h4>{provider.provider_id}</h4>
      <p>{words.server[provider.server]}</p>
      {provider.requests !== null && (
        <p>{words.requests(provider.requests.open, provider.requests.waiting)}</p>
      )}
      {provider.server === "answers" &&
        (loaded === null ? (
          <p>{words.loadedUnknown}</p>
        ) : loaded.length === 0 ? (
          <p>{words.nothingInMemory}</p>
        ) : (
          <ul aria-label={words.inMemory}>
            {loaded.map((model) => (
              <li key={model.name}>
                {model.name} ·{" "}
                {model.memory_bytes === null
                  ? words.unmeasured
                  : format.modelSize(model.memory_bytes)}
                {model.until_ms !== null &&
                  ` · ${words.until(format.time(new Date(model.until_ms).toISOString()))}`}
              </li>
            ))}
          </ul>
        ))}
      <ul>
        {provider.models.map((model) => (
          <li key={model.model_id}>
            {model.model_id} · <Speed call={model} now={now} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** The first word and the speed of the last call of a model, with its age. A model nobody called today is "not measured". */
function Speed({ call, now }: { readonly call: ModelNow; readonly now: number }) {
  const { computer: words } = useFrameWords();
  const format = useFormat();
  const last = call.last_call;
  if (last === null) return <>{words.notMeasuredToday}</>;
  const first =
    last.ttft_ms === null ? words.unmeasured : words.firstWord(format.duration(last.ttft_ms));
  const speed =
    last.decode_tps === null
      ? words.unmeasured
      : words.perSecond(format.number(Math.round(last.decode_tps)));
  return (
    <>
      {first} · {speed} · {words.ago(format.duration(now - last.ended_ms))}
    </>
  );
}
