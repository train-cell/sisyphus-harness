/** `external`, `external on` and `external off`: programs of others that may do a part of a task (plan §8.6). All are off until the owner says yes. */
import {
  EXTERNAL_WORKERS,
  type ExternalName,
  isExternal,
  NOT_YET,
  ORCHESTRATION_FLAGS,
  TERMS,
  TERMS_READ,
  workerOf,
} from "@harness/orchestrator";
import { BRAND, type KernelClient } from "@harness/protocol";
import { type Given, numberOf, textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { count, type Look, table, wrapped } from "../show/look.ts";
import {
  MOST_MINUTES,
  readExternal,
  type SwitchedOn,
  USUAL_MINUTES,
  writeExternal,
} from "../team/external-file.ts";
import { closedText, foundIn, problemOf } from "../team/external-ready.ts";
import { EVERY_MODEL, KNOWN_FLAGS, storedFlags, storeFlag } from "../work/flags.ts";
import { readSandbox } from "../work/sandbox-file.ts";

const FLAG = KNOWN_FLAGS.find(({ flag_id }) => flag_id === ORCHESTRATION_FLAGS.external.flag_id);
const UNCHANGED = "nothing was changed";
const NAMES = EXTERNAL_WORKERS.join(" or ");

export const external: Command = {
  name: "external",
  places: [],
  options: {},
  summary: "programs of others that may do a part of a task, and which of them are on",
  help: `Such a program is started as its maker has published it, in a copy of the project, in the sandbox of the kernel, and only for a part that
you give it: ${BRAND.command} run "…" --part "docs: …" --part "src: …" --give part-1=${EXTERNAL_WORKERS[0]}
Your checks and an agent of ${BRAND.name} decide whether its work is taken. ${BRAND.name} never reads its sign-in.`,
  async run({ output, kernel, look }) {
    const file = await readExternal(kernel.appHome);
    const isOn = kernel.hasHome && (await switchedOn(await kernel.system()));
    const listed = await Promise.all(
      EXTERNAL_WORKERS.map(async (name) => ({
        name,
        company: workerOf(name).company,
        ...(await stateOf(file.get(name), kernel.appHome)),
      })),
    );
    output.result({ is_on: isOn, workers: listed }, () =>
      [
        listText(listed, look),
        ...(isOn || file.size === 0
          ? []
          : [
              look.warn(
                `They are switched off all together. To switch them on: ${BRAND.command} flags set ${ORCHESTRATION_FLAGS.external.flag_id} on`,
              ),
            ]),
      ].join("\n"),
    );
    return EXIT.success;
  },
};

export const externalOn: Command = {
  name: "external on",
  places: ["NAME"],
  options: { program: { type: "string" }, minutes: { type: "string" } },
  summary: "read what it means that such a program works for you, and switch it on",
  help: `NAME is ${NAMES}. It shows where your words go and what the pages of its maker say, and then it asks. Only you can answer that, at a
terminal, so there is no --yes.
      --program PATH   where it lies. Without it, what this terminal finds by its name
      --minutes N      the most time that it gets for one part (${USUAL_MINUTES}, at most ${MOST_MINUTES})`,
  run: switchOn,
};

export const externalOff: Command = {
  name: "external off",
  places: ["NAME"],
  options: {},
  summary: "let such a program do nothing more",
  help: `NAME is ${NAMES}. It counts from the next start on, also in a task that works now.`,
  async run({ given, output, kernel }) {
    const name = nameIn(given);
    const file = new Map(await readExternal(kernel.appHome));
    if (file.delete(name)) await writeExternal(kernel.appHome, file);
    output.result({ name, state: "off" }, () => `✓ ${name} gets nothing to do`);
    return EXIT.success;
  },
};

async function switchOn({ given, io, output, kernel, look }: Invocation): Promise<ExitCode> {
  const name = nameIn(given);
  const minutes = numberOf(given, "minutes") ?? USUAL_MINUTES;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MOST_MINUTES)
    throw new UsageError(`--minutes is a whole number from 1 to ${MOST_MINUTES}`);
  const program = textOf(given, "program") ?? (await foundIn(io.env.PATH, name));
  if (program === null)
    throw new UsageError(
      `this terminal finds no program ${name}. Say where it lies with --program PATH`,
    );
  if (!program.startsWith("/")) throw new UsageError("--program is the whole path of the program");
  const problem = await problemOf(program);
  if (problem !== null) throw new UsageError(problem);
  const file = await readExternal(kernel.appHome);
  output.note(noticeText(name, program, minutes, look));
  if (!hasPerson(io))
    throw new PersonNeeded(
      `only you can say yes to this, at a terminal: ${BRAND.command} external on ${name}`,
    );
  if (!(await askYes(io, `Let ${name} do the parts that you give it?`, UNCHANGED)))
    throw new PersonNeeded(UNCHANGED);
  const mine: SwitchedOn = { program, minutes, agreed: TERMS_READ };
  await writeExternal(kernel.appHome, new Map([...file, [name, mine]]));
  await flagOn(await kernel.owner());
  const closed = await closedText(program, await readSandbox(kernel.appHome));
  output.result({ name, state: "on", ...mine, problem: closed }, () =>
    [
      look.good(`✓ ${name} is on. It does only what you give it with --give`),
      ...(closed === null ? [] : [look.warn(wrapped(closed, look.width))]),
    ].join("\n"),
  );
  return EXIT.success;
}

function nameIn({ places }: Given): ExternalName {
  const [name = ""] = places;
  if (isExternal(name)) return name;
  throw new UsageError(`there is no worker "${name}". There are: ${EXTERNAL_WORKERS.join(", ")}`);
}

/** Everything that the yes is for. */
function noticeText(name: ExternalName, program: string, minutes: number, look: Look): string {
  const { company } = workerOf(name);
  const { says, pages } = TERMS[name];
  const point = (text: string) => `- ${wrapped(text, look.width - 2).replaceAll("\n", "\n  ")}`;
  return [
    look.strong(`${name}, a program of ${company}`),
    point(`It is ${program}, and it is started as it is.`),
    point(
      `What it is told and what it reads of your project goes to ${company}, under your agreement with them.`,
    ),
    point(
      `It works in a copy of the project, for at most ${count(minutes, "minute")}, and only on parts that you give it with --give. You are asked before each start.`,
    ),
    point(
      `Your checks and an agent of ${BRAND.name} decide whether its work is taken. ${BRAND.name} never reads its password, its keys or its settings.`,
    ),
    point("What it costs is not seen here, and no limit of a task holds it."),
    point(NOT_YET),
    look.strong(`What the pages of ${company} said on ${TERMS_READ}, in our words`),
    ...says.map(point),
    "The pages count, and not these words. Read them:",
    ...pages.map((page) => `  ${page}`),
  ].join("\n");
}

/** For every model. A model with a row of its own keeps it, and `flags` shows it. */
const rowOf = async (client: KernelClient) =>
  (await storedFlags(client)).find(
    ({ flag_id, model_id }) => flag_id === FLAG?.flag_id && model_id === EVERY_MODEL,
  );
const switchedOn = async (client: KernelClient) => (await rowOf(client))?.value.value === true;

async function flagOn(owner: KernelClient): Promise<void> {
  const row = await rowOf(owner);
  if (FLAG === undefined || row?.value.value === true) return;
  await storeFlag(owner, FLAG, { kind: "switch", value: true }, EVERY_MODEL, row);
}

interface State {
  readonly state: "off" | "on" | "blocked";
  readonly program: string | null;
  readonly minutes: number | null;
  readonly agreed: string | null;
  readonly problem: string | null;
}

async function stateOf(on: SwitchedOn | undefined, appHome: string): Promise<State> {
  if (on === undefined)
    return { state: "off", program: null, minutes: null, agreed: null, problem: null };
  const problem =
    on.agreed === TERMS_READ
      ? ((await problemOf(on.program)) ??
        (await closedText(on.program, await readSandbox(appHome))))
      : "the notice is another one since you have said yes. Switch it on again to read it";
  return { ...on, state: problem === null ? "on" : "blocked", problem };
}

const SIGN: Readonly<Record<State["state"], string>> = { off: "-", on: "✓", blocked: "!" };

function listText(
  listed: readonly (State & { readonly name: string; readonly company: string })[],
  look: Look,
): string {
  const rows = listed.map(({ name, company, state, program, minutes, problem }) => [
    `${SIGN[state]} ${state}`,
    name,
    problem ??
      (program === null
        ? `a program of ${company}`
        : `${program}, at most ${count(minutes ?? 0, "minute")} for a part`),
  ]);
  return table(rows, look.width);
}
