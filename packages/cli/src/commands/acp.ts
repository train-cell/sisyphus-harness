/**
 * `acp`: the server for an editor (plan H9). The editor starts this program and speaks the Agent Client Protocol with it over its pipes, so
 * stdout has the protocol and nothing else. It is off until the owner turns it on, and it ends with the editor.
 */
import { Readable, Writable } from "node:stream";
import type { ModeName } from "@harness/acp";
import { ACP_FLAG } from "@harness/acp/flag";
import { BRAND } from "@harness/protocol";
import { oneLine, visible } from "@harness/tools/text";
import { type Given, textOf } from "../arguments.ts";
import { messageOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { keepKernel } from "../gateway/keep-kernel.ts";
import { withoutHome } from "../output.ts";
import { VERSION } from "../version.ts";
import { BUDGET_HELP, BUDGET_OPTIONS, capsOf } from "../work/budget.ts";
import { MODE_HELP, modeOf } from "../work/contract.ts";
import { patienceOf } from "../work/go-on.ts";
import { projectAt } from "../work/project.ts";
import { preferenceIn } from "./run.ts";

const MINUTE = 60_000;
/** So long an editor has for the last words. Its runs have ended before. */
const LAST_MS = 5_000;
const NAMED = ["model", "prefer", ...Object.keys(BUDGET_OPTIONS)];
const SWITCHES = ["local-only", "no-servers"];
/** From the one that the person has given, the ones that may do less. An editor chooses among them and has no other. */
const MODES: Readonly<Record<ModeName, readonly [ModeName, ...ModeName[]]>> = {
  "accept-edits": ["accept-edits", "ask", "plan"],
  worktree: ["worktree", "ask", "plan"],
  ask: ["ask", "plan"],
  plan: ["plan"],
};

/** What another program may choose when the person has given it this mode: that one, and what may do less. */
export function modesUnder(typed: string): (typeof MODES)[ModeName] {
  if (!Object.hasOwn(MODES, typed))
    throw new UsageError(`--mode is ${Object.keys(MODES).join(", ")}, not "${typed}"`);
  return MODES[typed as ModeName];
}

export const acp: Command = {
  name: "acp",
  places: [],
  options: {
    root: { type: "string" },
    mode: { type: "string", short: "m" },
    model: { type: "string" },
    prefer: { type: "string" },
    check: { type: "string", multiple: true },
    "local-only": { type: "boolean" },
    "no-servers": { type: "boolean" },
    "wait-minutes": { type: "string" },
    ...BUDGET_OPTIONS,
  },
  summary: "work inside an editor that speaks the Agent Client Protocol",
  help: `Your editor starts this and speaks with it. Switch it on once, and put the command into the settings of the editor:
  ${BRAND.command} flags set ${ACP_FLAG.flag_id} on
Every prompt is a run like that of ${BRAND.command} run, with these options. An editor can choose a mode that may do less, and never more. Nothing proves that a person answers in an editor, so it shows you a
question and can say no, and you say yes in a terminal with ${BRAND.command} approve. When the editor closes, its run is cancelled.
  --root DIR          the project (the folder in which the editor starts it)
${MODE_HELP}
  --model NAME        PROVIDER/MODEL. No other one is asked then
  --prefer WAY        economy, balanced or thorough
  --local-only        nothing of these runs leaves this computer
  --check COMMAND     has to pass at the end. Can be given more than once
  --no-servers        without the MCP servers of the project
  --wait-minutes N    how long a question waits for ${BRAND.command} approve (60). The time of the run goes on meanwhile and can end before
For each prompt:
${BUDGET_HELP}`,
  run: serve,
};

async function serve(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  if (output.form !== "human")
    throw new UsageError("acp speaks the protocol of the editor, and no other form");
  if (io.stdin.isTTY === true)
    throw new UsageError(
      `an editor starts this and speaks with it. Put this into the settings of your editor: ${BRAND.command} acp`,
    );
  // Only here, as with the interface: every other command would start slower by the protocol and by what shows a run.
  const { MAX_MESSAGE_BYTES, serveEditor, WORDS } = await import("@harness/acp");
  const { ndJsonStream } = await import("@harness/acp/protocol");
  const { Conversations, mustBeOn } = await import("../acp/conversations.ts");
  // What is wrong in the words is said before the editor waits for an answer.
  const words = wordsOf(given);
  const mode = (textOf(given, "mode") ?? "ask") as ModeName;
  const system = await kernel.system();
  await mustBeOn(system);
  const { ref } = await projectAt(textOf(given, "root") ?? io.cwd, io.env);
  const texts = WORDS[look.language ?? "en"];
  const keeper = keepKernel(kernel, ({ code, detail }) =>
    output.note(look.warn(`! ${oneLine(`${code}: ${detail}`, 400)}`)),
  );
  const conversations = new Conversations({
    ...{ on: invocation, words, titles: texts },
    project: ref,
  });
  const server = serveEditor(
    {
      info: { name: BRAND.command, title: BRAND.name, version: VERSION },
      ...{ words: texts, root: ref.root, modes: MODES[mode] },
      work: (prompt) => conversations.work(prompt),
      ...{ load: conversations.load, list: conversations.list },
      why(error) {
        // The kernel can have gone. The next prompt finds a new one.
        keeper.look();
        return visible(withoutHome(messageOf(error), io.env.HOME));
      },
    },
    ndJsonStream(
      Writable.toWeb(io.stdout),
      Readable.toWeb(io.stdin) as ReadableStream<Uint8Array>,
      {
        maxMessageBytes: MAX_MESSAGE_BYTES,
      },
    ),
  );
  output.note(look.quiet(`· an editor works in ${ref.root}`));
  let broken: string | null = null;
  try {
    broken = await Promise.race([server.closed, stopped(io.interrupted)]);
    if (broken !== null) output.note(look.warn(`! ${broken}`));
  } finally {
    // As with Ctrl-C each run is cancelled and has its receipt before the connection to the kernel ends.
    await server.close();
    await conversations.close();
    await keeper.stop();
  }
  const wrong = broken === null ? EXIT.success : EXIT.invalidRequest;
  const code = io.interrupted.aborted ? EXIT.interrupted : wrong;
  // What an editor does not read stays unwritten, and would keep the program for ever. The timer itself does not.
  if (io.stdout.writableLength > 0) setTimeout(() => process.exit(code), LAST_MS).unref();
  return code;
}

/** What the person has chosen for every prompt, as options of `run`. */
function wordsOf(given: Given): string[] {
  modeOf(given);
  capsOf(given);
  preferenceIn(given);
  const named = NAMED.flatMap((name) => {
    const value = textOf(given, name);
    return value === undefined ? [] : [`--${name}=${value}`];
  });
  const { check } = given.options;
  const checks = Array.isArray(check) ? check.map((command) => `--check=${command}`) : [];
  const switches = SWITCHES.filter((name) => given.options[name] === true);
  // Nobody at a terminal watches it, so a question waits as long as with `run --detach`.
  const minutes = patienceOf(given, true) / MINUTE;
  return [...named, ...checks, ...switches.map((name) => `--${name}`), `--wait-minutes=${minutes}`];
}

const stopped = (interrupted: AbortSignal): Promise<null> =>
  new Promise((done) => {
    if (interrupted.aborted) done(null);
    interrupted.addEventListener("abort", () => done(null), { once: true });
  });
