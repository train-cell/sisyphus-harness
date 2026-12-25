/**
 * How this computer is at the moment (plan H13 "A hardware monitor opens on demand"): what is full, what works, and what background work waits
 * for. It asks only while somebody looks, because the answer costs the computer something as well.
 */
import type { HardwareStatus } from "@harness/bff/wire";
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
      {({ machine, limits, at_once, free_bytes }) => (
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
      )}
    </Loaded>
  );
}
