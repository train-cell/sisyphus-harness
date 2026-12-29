/**
 * Where each command stands. Only the file of the command that was asked for is loaded: all of them together take longer than most commands do
 * (plan §7.8). A command that is missing here is found too, only later, and `find.test.ts` says so.
 */
import { commandIn } from "./arguments.ts";
import type { Command } from "./command.ts";

type File = () => Promise<object>;

const FILES: readonly (readonly [names: string, file: File])[] = [
  ["run, work-on", () => import("./commands/run.ts")],
  ["tui", () => import("./tui/command.ts")],
  ["watch", () => import("./commands/watch.ts")],
  ["watch-files", () => import("./commands/watch-files.ts")],
  ["web", () => import("./commands/web.ts")],
  ["app", () => import("./commands/app.ts")],
  [
    "devices, devices allow, devices disallow, devices remove",
    () => import("./commands/devices.ts"),
  ],
  ["review", () => import("./commands/review.ts")],
  ["check-changes", () => import("./commands/check-changes.ts")],
  ["commit-words", () => import("./commands/commit-words.ts")],
  ["ci-file", () => import("./commands/ci-file.ts")],
  ["copies", () => import("./commands/copies.ts")],
  ["approve, deny", () => import("./commands/decide.ts")],
  ["cancel", () => import("./commands/cancel.ts")],
  ["resume", () => import("./commands/resume.ts")],
  ["explain, inspect", () => import("./commands/inspect.ts")],
  ["costs", () => import("./commands/costs.ts")],
  ["trace export", () => import("./commands/trace.ts")],
  ["fork", () => import("./commands/fork.ts")],
  ["history", () => import("./commands/history.ts")],
  ["sessions", () => import("./commands/sessions.ts")],
  ["context", () => import("./commands/context.ts")],
  ["changelog", () => import("./commands/changelog.ts")],
  ["completion", () => import("./commands/completion.ts")],
  ["sessions export", () => import("./commands/sessions-export.ts")],
  ["sessions import", () => import("./commands/sessions-import.ts")],
  ["sessions name", () => import("./commands/sessions-name.ts")],
  ["sessions archive", () => import("./commands/sessions-archive.ts")],
  ["sessions find", () => import("./commands/sessions-find.ts")],
  ["sessions stats", () => import("./commands/sessions-stats.ts")],
  ["sessions tree", () => import("./commands/sessions-tree.ts")],
  ["init", () => import("./commands/init.ts")],
  ["instructions", () => import("./commands/instructions.ts")],
  ["import, import home", () => import("./commands/import.ts")],
  ["hooks, hooks approve, hooks withdraw", () => import("./commands/hooks.ts")],
  [
    "folders, folders allow, folders refuse, folders withdraw",
    () => import("./commands/folders.ts"),
  ],
  ["external, external on, external off", () => import("./commands/external.ts")],
  ["gateway", () => import("./commands/gateway.ts")],
  ["gateway whatsapp", () => import("./commands/gateway-whatsapp.ts")],
  ["acp", () => import("./commands/acp.ts")],
  ["mcp serve", () => import("./commands/mcp-serve.ts")],
  ["mcp signin, mcp signout", () => import("./commands/mcp-signin.ts")],
  ["gateway token, gateway tokens, gateway revoke", () => import("./commands/gateway-tokens.ts")],
  ["gateway hook, gateway hooks, gateway unhook", () => import("./commands/gateway-hooks.ts")],
  ["gateway questions, gateway answer", () => import("./commands/gateway-questions.ts")],
  ["flags, flags set", () => import("./commands/flags.ts")],
  ["servers", () => import("./commands/servers-list.ts")],
  [
    "memory, memory show, memory find, memory confirm, memory refuse, memory forget",
    () => import("./commands/memory.ts"),
  ],
  ["learn, learn yes, learn on, learn off", () => import("./commands/learn.ts")],
  ["learn show", () => import("./commands/learn-show.ts")],
  ["sandbox, sandbox open, sandbox close", () => import("./commands/sandbox.ts")],
  ["places add, places list, places remove", () => import("./commands/places.ts")],
  [
    "models, models find, models tokens, models use, models alias",
    () => import("./commands/models.ts"),
  ],
  ["servers add, servers remove", () => import("./commands/servers.ts")],
  ["servers import", () => import("./commands/servers-import.ts")],
  ["models add", () => import("./commands/models-add.ts")],
  ["models check", () => import("./commands/models-check.ts")],
  ["models prices", () => import("./commands/models-prices.ts")],
  ["models trial", () => import("./commands/models-trial.ts")],
  ["key set, key command, key status, key delete", () => import("./commands/key.ts")],
  ["jobs, jobs read, jobs stop", () => import("./commands/jobs.ts")],
  [
    "cron, cron add, cron run, cron pause, cron resume, cron history",
    () => import("./commands/cron.ts"),
  ],
  ["cron task", () => import("./commands/cron-task.ts")],
  ["cron command", () => import("./commands/cron-command.ts")],
  [
    "daemon, daemon start, daemon stop, daemon status, daemon serve",
    () => import("./commands/daemon.ts"),
  ],
  ["daemon worker", () => import("./commands/daemon-worker.ts")],
  ["away, away on, away off, away status", () => import("./commands/away.ts")],
  ["bench hardware", () => import("./commands/bench.ts")],
  ["bench model", () => import("./commands/bench-model.ts")],
  ["bench lower", () => import("./commands/bench-lower.ts")],
  ["rewind", () => import("./commands/rewind.ts")],
  ["rollback", () => import("./commands/rollback.ts")],
  [
    "undo, restore, evolve, evolve on, evolve off, evolve auto, evolve show, evolve prove, evolve approve, evolve reject, evolve keep, evolve release, evolve costs, evolve go-on, evolve switches",
    () => import("./history/commands.ts"),
  ],
  [
    "plugins, plugins review, plugins archive, plugins restore",
    () => import("./plugins/commands.ts"),
  ],
  [
    "plugin look, plugin get, plugin updates, plugin update, plugin add, plugin bundle, plugin try, plugin on, plugin off",
    () => import("./commands/plugin.ts"),
  ],
  [
    "overlay, overlay begin, overlay take, overlay drop, overlay update, overlay back, overlay export",
    () => import("./overlay/commands.ts"),
  ],
  ["eval compare", () => import("./commands/compare.ts")],
  ["eval experiment", () => import("./commands/experiment.ts")],
  ["eval pilot", () => import("./commands/pilot.ts")],
  ["doctor", () => import("./commands/doctor.ts")],
  ["rules, rules allow, rules check, rules withdraw", () => import("./commands/rules.ts")],
  [
    "skills, skills list, skills lock, skills unlock, skills archive, skills restore",
    () => import("./commands/skills.ts"),
  ],
  ["config, config set", () => import("./commands/config.ts")],
  ["config export, config import", () => import("./commands/config-move.ts")],
  ["goal", () => import("./commands/goal.ts")],
  ["agents, agents approve, agents withdraw", () => import("./commands/agents.ts")],
  ["tell", () => import("./commands/tell.ts")],
  ["report", () => import("./commands/report.ts")],
  ["demo", () => import("./commands/demo.ts")],
  ["evolve critic", () => import("./commands/critic.ts")],
  ["evolve writer", () => import("./commands/writer.ts")],
  ["grow", () => import("./grow/grow.ts")],
];

const PLACES = FILES.flatMap(([names, file]) => names.split(", ").map((name) => ({ name, file })));

export const NAMES: readonly string[] = PLACES.map(({ name }) => name);

export interface Asked {
  readonly command: Command;
  readonly rest: readonly string[];
}

/** What people type first when they want to see what there is, and the command that shows it. */
const LISTS: Readonly<Record<string, string>> = {
  ...{
    plugin: "plugins",
    plugins: "plugins",
    mcp: "servers",
    server: "servers",
    servers: "servers",
  },
  ...{
    model: "models",
    models: "models",
    job: "jobs",
    jobs: "jobs",
    cron: "cron",
    agents: "agents",
  },
};

/** `plugin list` is `plugins`, and `mcp list` is `servers`. */
function asListed(words: readonly string[]): readonly string[] {
  const [first = "", second, ...rest] = words;
  const list = second === "list" && Object.hasOwn(LISTS, first) ? LISTS[first] : undefined;
  return list === undefined ? words : [list, ...rest];
}

const isCommand = (value: unknown): value is Command =>
  typeof value === "object" && value !== null && "run" in value && "summary" in value;

export async function find(typed: readonly string[]): Promise<Asked | null> {
  const words = asListed(typed);
  const place = commandIn(words, PLACES);
  if (place !== null) {
    const { name, file } = place.command;
    // The commands of the overlay stand in one list.
    const command = Object.values(await file())
      .flat()
      .filter(isCommand)
      .find((one) => one.name === name);
    if (command !== undefined) return { command, rest: place.rest };
  }
  return commandIn(words, (await import("./commands.ts")).COMMANDS);
}
