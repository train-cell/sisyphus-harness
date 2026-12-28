/**
 * `away`: away mode from the terminal (plan §13, §14). The kernel holds the mode and keeps the computer awake, and it is the same method that the page
 * `/settings/away` uses. This command only asks for it and shows what the kernel has said: it gives no right to anything, and it ends with the
 * kernel, at its time, with the battery, or with `away off`.
 */
import { randomUUID } from "node:crypto";
import { type KernelClient, KernelError, type MethodParams } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { type Given, numberOf, textOf } from "../arguments.ts";
import { UNTIL_FORMS, untilOf } from "../away/until.ts";
import { type Away, awayWordsOf, type Machine } from "../away/words.ts";
import type { Command, Invocation } from "../command.ts";
import { HOME_LOCK, isHeld } from "../daemon/lock.ts";
import { Refused, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { type Language, languageOf } from "../history/language.ts";
import { localTime } from "../show/look.ts";
import { dollarsIn } from "../work/budget.ts";

const LETTERS = 200;
/** What may begin while nobody is here. The usual one is what the page has first: the jobs that the person has made. */
const MAY_RUN: Readonly<Record<string, Away["may_run"]>> = {
  cron: ["cron"],
  all: ["cron", "trials"],
  nothing: [],
};

export const away: Command = {
  name: "away",
  places: [],
  options: {},
  summary: "keep this computer awake while you are not here: on, off, and how it is",
  help: `Shows what the kernel says: on or off, until when, why, what may begin meanwhile, and the battery.
  away on --until 18:30 --reason "at work"    keeps the computer awake until then
  away off                                    you are back
It ends by itself at its time, below 20 % of battery, and with the kernel. It gives no right to anything.`,
  run: (invocation) => show(invocation),
};

export const awayStatus: Command = {
  name: "away status",
  places: [],
  options: {},
  summary: "whether away mode is on, until when, and what the battery says",
  help: "The same as: away. As JSON with --json.",
  run: (invocation) => show(invocation),
};

export const awayOn: Command = {
  name: "away on",
  places: [],
  options: {
    until: { type: "string" },
    reason: { type: "string" },
    "may-run": { type: "string" },
    "max-tokens": { type: "string" },
    "max-cost": { type: "string" },
  },
  summary: "you go away: the computer stays awake, and what you name may begin",
  help: `  --until TIME      ${UNTIL_FORMS}. Ten hours when left out, seven days at most
  --reason TEXT     one line for whoever looks at the computer meanwhile
  --may-run WHAT    cron (the jobs that you have made, the usual one), all (also the tests of its own changes), or nothing
  --max-tokens N, --max-cost USD   the most that all of this may use. Your other limits hold in any case
A second away on changes the first one. It is refused below 20 % of battery, and when the battery cannot be read.`,
  async run({ given, io, output, kernel, look }): Promise<ExitCode> {
    const words = awayWordsOf(languageOf(io.env));
    const plan = planOf(given, new Date());
    const owner = await kernel.owner();
    let now: Away;
    try {
      now = await owner.call("kernel.away_mode_set", {
        command_id: `away-${randomUUID()}`,
        ...plan,
      });
    } catch (error) {
      if (!(error instanceof KernelError && error.code === "ERR_AWAY_REFUSED")) throw error;
      // The kernel says that it is refused. What the battery says is the reason that a person can do something about.
      throw new Refused(error.code, words.refused(words.battery(await machineOf(owner))));
    }
    const machine = await machineOf(owner);
    // The kernel ends after half an hour without a client, and away mode with it. The lasting program is the client that stays.
    const lasting_program = await isHeld(await kernel.system(), HOME_LOCK);
    if (!lasting_program) output.note(look.warn(words.noProgram));
    output.result({ ...asValue(now, machine), lasting_program }, () =>
      [
        words.begins(localTime(now.until_utc ?? "")),
        ...linesOf(now, machine, languageOf(io.env)).slice(1),
        words.noRight,
      ].join("\n"),
    );
    return EXIT.success;
  },
};

export const awayOff: Command = {
  name: "away off",
  places: [],
  options: {},
  summary: "you are back: the computer may sleep again",
  help: "What has begun goes on. More of it does not begin by itself than before.",
  async run({ io, output, kernel }): Promise<ExitCode> {
    const words = awayWordsOf(languageOf(io.env));
    const owner = await kernel.owner();
    const before = await owner.call("kernel.away_mode_status", {});
    const now = await owner.call("kernel.away_mode_set", {
      command_id: `away-${randomUUID()}`,
      until_utc: null,
    });
    output.result(asValue(now, await machineOf(owner)), () =>
      before.is_on ? words.isOff : words.wasOff,
    );
    return EXIT.success;
  },
};

async function show({ io, output, kernel }: Invocation): Promise<ExitCode> {
  const system = await kernel.system();
  const machine = await machineOf(system);
  output.result(asValue(machine.away, machine), () =>
    linesOf(machine.away, machine, languageOf(io.env)).join("\n"),
  );
  return EXIT.success;
}

const machineOf = async (kernel: KernelClient): Promise<Machine> =>
  (await kernel.call("kernel.resource_status", {})).machine;

/** What a program reads: the answer of the kernel as it is, and beside it the battery that the kernel has read. */
const asValue = (now: Away, { power, battery_percent }: Machine) => ({
  ...now,
  power,
  battery_percent,
});

export function linesOf(
  now: Away,
  machine: Pick<Machine, "power" | "battery_percent">,
  language: Language,
): string[] {
  const words = awayWordsOf(language);
  const power = `  ${words.power}: ${words.battery(machine)}`;
  if (!now.is_on)
    return [words.off, ...(now.ended === null ? [] : [`  ${words.ended[now.ended]}`]), power];
  const limits = [
    ...(now.max_tokens === null ? [] : [words.tokens(now.max_tokens)]),
    ...(now.max_cost_usd === null ? [] : [words.dollars(now.max_cost_usd)]),
  ];
  const work = now.may_run.map((one) => words.works[one]);
  return [
    words.on(localTime(now.until_utc ?? "")),
    `  ${words.since}: ${localTime(now.since_utc ?? "")}`,
    ...(now.reason === null ? [] : [`  ${words.reason}: ${oneLine(now.reason, LETTERS)}`]),
    `  ${words.awake}: ${now.keeps_awake ? words.awakeYes : words.awakeNo}`,
    `  ${words.mayRun}: ${work.length === 0 ? words.nothing : work.join(", ")}`,
    `  ${words.limits}: ${limits.length === 0 ? words.noLimit : limits.join(", ")}`,
    power,
  ];
}

function planOf(given: Given, now: Date): MethodParams["kernel.away_mode_set"] {
  const work = textOf(given, "may-run") ?? "cron";
  const may_run = Object.hasOwn(MAY_RUN, work) ? MAY_RUN[work] : undefined;
  if (may_run === undefined)
    throw new UsageError(`--may-run is ${Object.keys(MAY_RUN).join(", ")}, not "${work}"`);
  const reason = textOf(given, "reason")?.trim();
  const max_tokens = numberOf(given, "max-tokens");
  const max_cost_usd = dollarsIn(given);
  return {
    until_utc: untilOf(textOf(given, "until"), now).toISOString(),
    may_run: [...may_run],
    ...(reason === undefined || reason === "" ? {} : { reason }),
    ...(max_tokens === undefined ? {} : { max_tokens }),
    ...(max_cost_usd === undefined ? {} : { max_cost_usd }),
  };
}
