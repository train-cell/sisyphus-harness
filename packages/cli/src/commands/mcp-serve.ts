/**
 * `mcp serve`: this program as an MCP server for another agent (plan M8.2, H4). The other program starts it and speaks with it over its pipes,
 * so stdout has the protocol and nothing else. It listens nowhere, and it ends with the other program.
 */
import { BRAND } from "@harness/protocol";
import { EFFORTS } from "@harness/router";
import { oneLine, visible } from "@harness/tools/text";
import { type Given, numberOf, textOf } from "../arguments.ts";
import { codeOf, messageOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { keepKernel } from "../gateway/keep-kernel.ts";
import { withoutHome } from "../output.ts";
import { MCP_SERVE_FLAG } from "../serve/flag.ts";
import { VERSION } from "../version.ts";
import { BUDGET_HELP, BUDGET_OPTIONS, capsOf } from "../work/budget.ts";
import { MODE_HELP } from "../work/contract.ts";
import { patienceOf } from "../work/go-on.ts";
import { projectAt } from "../work/project.ts";
import { modesUnder } from "./acp.ts";
import { preferenceIn } from "./run.ts";

const MINUTE = 60_000;
/** So long the other program has for the last words. */
const LAST_MS = 5_000;
const MOST_AT_ONCE = 8;

export const mcpServe: Command = {
  name: "mcp serve",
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
    "at-once": { type: "string" },
    ...BUDGET_OPTIONS,
  },
  summary: "give tasks to this program from another agent, as an MCP server over its pipes",
  help: `The other agent starts this and speaks with it. Switch it on once, and put the command into the MCP settings of that agent:
  ${BRAND.command} flags set ${MCP_SERVE_FLAG.flag_id} on
  {"mcpServers": {"${BRAND.command}": {"command": "${BRAND.command}", "args": ["mcp", "serve"]}}}
It gets three tools: run_task, task_state and task_answer. Each task is a run like that of ${BRAND.command} run --detach, with these options. The
other agent can choose less than you give here and never more, and it hears of no other run. A question comes to you: ${BRAND.command} approve,
Studio or your phone. A task goes on when the other agent has gone.
  --root DIR          the project (the folder in which it is started)
${MODE_HELP}
                      It is the most that a task may do. Without it, and for a task that names no mode: plan
  --model NAME        PROVIDER/MODEL. No other one is asked then
  --prefer WAY        economy, balanced or thorough
  --local-only        nothing of these runs leaves this computer
  --check COMMAND     has to pass at the end. Can be given more than once
  --no-servers        without the MCP servers of the project
  --wait-minutes N    how long a question waits for you (60)
  --at-once N         so many tasks at once (1). Beside each other they work only in plan or worktree
For all tasks together, but for the time, which is for each:
${BUDGET_HELP}`,
  run: serve,
};

async function serve(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  if (output.form !== "human")
    throw new UsageError("mcp serve speaks the protocol of MCP, and no other form");
  if (io.stdin.isTTY === true)
    throw new UsageError(
      `another agent starts this and speaks with it. How to set it up: ${BRAND.command} mcp serve --help`,
    );
  // What is wrong in the words is said before anybody waits for an answer.
  const modes = modesUnder(textOf(given, "mode") ?? "plan");
  const caps = capsOf(given, EFFORTS[preferenceIn(given)].budget);
  const atOnce = numberOf(given, "at-once") ?? 1;
  if (atOnce < 1 || atOnce > MOST_AT_ONCE)
    throw new UsageError(`--at-once is from 1 to ${MOST_AT_ONCE}`);
  const words = wordsOf(given);
  const { ref } = await projectAt(textOf(given, "root") ?? io.cwd, io.env);
  // Only here: every other command would start slower by the protocol.
  const { serveTools } = await import("@harness/mcp");
  const { mustServe, ServedTasks } = await import("../serve/tasks.ts");
  await mustServe(await kernel.system());
  const keeper = keepKernel(kernel, ({ code, detail }) =>
    output.note(look.warn(`! ${oneLine(`${code}: ${detail}`, 400)}`)),
  );
  const tasks = new ServedTasks({
    on: invocation,
    ...{ root: ref.root, words, modes, caps, atOnce },
  });
  const serving = serveTools({
    info: { name: BRAND.command, title: BRAND.name, version: VERSION },
    instructions: `Tasks for ${BRAND.name}, an agent of its own that works in one project. It keeps its own rules and asks its own person.`,
    tools: tasks.tools,
    input: io.stdin,
    output: io.stdout,
    why(error) {
      // The kernel can have gone. The next call finds a new one.
      keeper.look();
      return `${oneLine(visible(withoutHome(messageOf(error), io.env.HOME)), 1_000)} (${codeOf(error)})`;
    },
  });
  output.note(look.quiet(`· another agent can give tasks in ${ref.root}`));
  try {
    await Promise.race([serving.closed, stopped(io.interrupted)]);
  } finally {
    await serving.close();
    await keeper.stop();
  }
  const code = io.interrupted.aborted ? EXIT.interrupted : EXIT.success;
  // What the other program does not read stays unwritten, and would keep this one for ever. The timer itself does not.
  if (io.stdout.writableLength > 0) setTimeout(() => process.exit(code), LAST_MS).unref();
  return code;
}

/** What the person has chosen for every task, as options of `run`. The mode and the limits come with each task. */
function wordsOf(given: Given): string[] {
  const named = ["model", "prefer"].flatMap((name) => {
    const value = textOf(given, name);
    return value === undefined ? [] : [`--${name}=${value}`];
  });
  const { check } = given.options;
  const checks = Array.isArray(check) ? check.map((command) => `--check=${command}`) : [];
  const switches = ["local-only", "no-servers"].filter((name) => given.options[name] === true);
  const minutes = patienceOf(given, true) / MINUTE;
  return [...named, ...checks, ...switches.map((name) => `--${name}`), `--wait-minutes=${minutes}`];
}

const stopped = (interrupted: AbortSignal): Promise<void> =>
  new Promise((done) => {
    if (interrupted.aborted) done();
    interrupted.addEventListener("abort", () => done(), { once: true });
  });
