/**
 * What the program needs, and what it has (plan §7.7, H12). Each check looks at one thing, changes nothing, and names the next step when
 * something is missing. No check starts a model, sends a credential or asks a computer outside of this one.
 */
import { execFile } from "node:child_process";
import { access, constants, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { DoctorFine, DoctorLacks, SiteFinding } from "@harness/bff/wire";
import { BRAND, commandLine, PROTOCOL_VERSION } from "@harness/protocol";
import { levelText } from "../bench/model/words.ts";
import { codeOf, messageOf, OLDER_KERNEL } from "../cause.ts";
import { KERNEL_BUILD, type KernelDoor, kernelBinary } from "../kernel.ts";
import { lookAt } from "../look-at.ts";
import { askPorts } from "../models/ask-port.ts";
import { levelsOf } from "../models/levels.ts";
import { findModel, keysOf, type ModelsFile, readModels } from "../models/settings.ts";
import { tokensOf } from "../models/tokens.ts";
import { folderShown } from "../output.ts";
import { copyKept, missingIs, missingParts, missingWay, undoMissing } from "../parts/missing.ts";
import { count } from "../show/look.ts";
import { CODE_FILE, codeFileProblem, codeFileWhyText } from "../work/code-file.ts";
import { NETWORK_FILE, NetworkFileWrong, proxyVariables, readCompany } from "../work/company.ts";
import { hiddenPrograms, readSandbox } from "../work/sandbox-file.ts";
import { measuredText, NOT_MEASURED } from "./measured.ts";

/** `missing`: nothing works without it. `limited`: the program works, with less. */
export type State = "ok" | "missing" | "limited";

export interface Finding {
  readonly id: string;
  readonly name: string;
  readonly state: State;
  readonly says: string;
  /** The key of `says`: stable, and the same in every language. The page shows its own words under it, if it has any. */
  readonly key: string;
  /** What the sentence is about, for a page that says it in another language. A report has none: they name what the person has named. */
  readonly values?: NonNullable<SiteFinding["values"]>;
  /** What to do about it. */
  readonly next?: string;
  /** The key of `next`, which is the key of `says` with `.next` at its end. */
  readonly next_key?: string;
  /** What to do is one command. It is shown in one line, or whoever copies it copies the break with it. */
  readonly isCommand?: true;
}

export interface Around {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly kernel: KernelDoor;
  readonly signal: AbortSignal;
  /** Whether model servers of this computer may be asked for their list. */
  readonly asksServers: boolean;
  /**
   * Whether the answer goes into a report of a problem. Then it names nothing that the person has named: no folder of this computer, no
   * model, no provider and no key. The person at the terminal reads them, because they are what the next step is about.
   */
  readonly isReport: boolean;
}

type Answer = Omit<Finding, "id" | "name">;
interface Check {
  readonly id: string;
  readonly name: string;
  /** Null when there is nothing to say: then it has no line. */
  look(around: Around): Promise<Answer | null>;
}

const WAIT_MS = 10_000;
const GB = 1024 ** 3;
const run = promisify(execFile);

/** The last word of a sentence that is about something: what it is about. */
type About<All, Key extends keyof All> = All[Key] extends null ? [] : [values: All[Key]];
const about = ([values]: readonly unknown[]): Pick<Finding, "values"> =>
  values === undefined ? {} : { values: values as NonNullable<Finding["values"]> };

/** Each sentence has a key first: `<check id>.<what it says>`. The key does not change when the words do. */
const ok = <Key extends keyof DoctorFine>(
  key: Key,
  says: string,
  ...values: About<DoctorFine, Key>
): Answer => ({ state: "ok", says, key, ...about(values) });
const lacks =
  (state: State) =>
  <Key extends keyof DoctorLacks>(
    key: Key,
    says: string,
    next: string,
    ...values: About<DoctorLacks, Key>
  ): Answer => ({ state, says, key, next, next_key: `${key}.next`, ...about(values) });
const missing = lacks("missing");
const limited = lacks("limited");

/** A program that is there and gave no answer in time. It may work well: this computer had too much to do, so nothing has to be installed. */
const LATE = Symbol("no answer in time");
const late = (key: "git.late" | "kernel.late" | "sandbox.late"): Answer =>
  limited(
    key,
    `it gave no answer in ${WAIT_MS / 1_000} seconds`,
    "look again when this computer has less to do",
    { seconds: WAIT_MS / 1_000 },
  );

/** A place of this computer: for the person as it is, for a report without the name of the home folder. */
const placeIn = ({ env, isReport }: Around, path: string): string =>
  isReport ? folderShown(path, env.HOME ?? homedir(), "whole") : path;

/** What to do is one command with a place of this computer in it. A report says it without that place, in words. */
const inOneLine = ({ isReport }: Around, answer: Answer): Answer =>
  isReport ? answer : { ...answer, isCommand: true };

/** What the kernel writes in, the folder itself first. Below `store` there are files that are closed on purpose. */
const PARTS = [
  ...["", "config", "logs", "run", "secrets", "state", "state/ledger.sqlite"],
  ...["store", "store/archives", "store/artifacts", "store/blobs", "store/store.lock"],
];

/** The first part of the app folder that this program may not read and write. The kernel says of some of them only that a write was refused. */
async function closedPart(around: Around, appHome: string): Promise<Answer | null> {
  for (const part of PARTS) {
    const path = join(appHome, part);
    const isFolder = (await lookAt(path))?.isDirectory() ?? false;
    const wanted = constants.R_OK | constants.W_OK | (isFolder ? constants.X_OK : 0);
    const code = await access(path, wanted).then(
      () => null,
      (error: NodeJS.ErrnoException) => error.code,
    );
    const closed = { part, place: placeIn(around, appHome) };
    const shown = `${part === "" ? "" : `${part} in `}${closed.place}`;
    if (code === "EROFS")
      return missing(
        "home.only_reads",
        `${shown} is on a disk that only reads, so nothing new is kept`,
        "make that disk writable again",
        closed,
      );
    // One that is not there yet is made by the kernel.
    if (code !== "EACCES" && code !== "EPERM") continue;
    const says = `${shown} is closed for this program, so nothing new is kept`;
    const mode = isFolder ? "u+rwx" : "u+rw";
    const command = `chmod ${mode} ${commandLine([path])}`;
    const next = around.isReport ? `open it again: chmod ${mode}` : command;
    return inOneLine(
      around,
      missing("home.closed", says, next, { ...closed, commands: [command] }),
    );
  }
  return null;
}

/** The app folder is not there yet, and the first command makes it. Null when the nearest folder above it lets this program do that. */
async function closedAbove(around: Around, appHome: string): Promise<Answer | null> {
  let above = dirname(appHome);
  while ((await lookAt(above)) === null && above !== dirname(above)) above = dirname(above);
  const found = await lookAt(above);
  const [shown, place] = [placeIn(around, appHome), placeIn(around, above)];
  if (found?.isDirectory() === false)
    return missing("home.not_folder", `${place} is no folder`, "move that file away", { place });
  const code = await access(above, constants.W_OK | constants.X_OK).then(
    () => null,
    (error: NodeJS.ErrnoException) => error.code,
  );
  if (code === null) return null;
  const says = `${shown} is not there, and this program may not make it: ${place} is closed`;
  // Only its owner can open a folder.
  if (code === "EROFS" || found?.uid !== process.getuid?.())
    return missing("home.no_place", says, "name a folder of yours in APP_HOME", {
      ...{ place: shown, above: place },
    });
  const command = `chmod u+rwx ${commandLine([above])}`;
  const next = around.isReport ? "open that folder: chmod u+rwx" : command;
  return inOneLine(
    around,
    missing("home.above_closed", says, next, { place: shown, above: place, commands: [command] }),
  );
}

/** What projects are built and tested with. */
const TOOLS = ["node", "npm", "pnpm", "yarn", "python3", "uv", "cargo", "go", "make"];

const CHECKS: readonly Check[] = [
  {
    id: "node",
    name: "Node.js",
    look: async () => {
      const { node } = process.versions;
      return Number.parseInt(node, 10) >= 26
        ? ok("node.ok", node, { version: node })
        : missing("node.too_old", `${node} is too old`, "install Node.js 26 or newer", {
            version: node,
          });
    },
  },
  {
    id: "git",
    name: "Git",
    look: async ({ env, signal }) => {
      const said = await answerOf("git", ["--version"], env, signal);
      if (said === LATE) return late("git.late");
      if (said === null)
        return missing(
          "git.missing",
          "it is not installed",
          "install Git: runs work in a copy of your branch",
        );
      const version = said.replace(/^git version /, "");
      return ok("git.ok", version, { version });
    },
  },
  {
    id: "kernel",
    name: "Kernel",
    look: async (around) => {
      const { env, kernel, signal } = around;
      const binary = kernelBinary(env);
      if (binary === null)
        return missing("kernel.not_built", "it is not built", `in a checkout: ${KERNEL_BUILD}`, {
          commands: [KERNEL_BUILD],
        });
      const said = await answerOf(binary, ["--version"], env, signal);
      if (said === LATE) return late("kernel.late");
      const place = placeIn(around, binary);
      if (said === null)
        return missing("kernel.not_start", `${place} does not start`, "build or install it again", {
          place,
        });
      if (!kernel.hasHome)
        return ok("kernel.first_run", `${said}, starts with the first run`, { version: said });
      const { server_version, protocol } = await (await kernel.system()).call("kernel.version", {});
      const [theirs, own] = [protocol, PROTOCOL_VERSION].map(
        ({ major, minor }) => `${major}.${minor}`,
      ) as [string, string];
      // The socket is as old as the kernel that listens at it.
      const [socket, program] = await Promise.all(
        [join(kernel.appHome, "run/kernel.sock"), binary].map(lookAt),
      );
      if (socket != null && program != null && socket.mtimeMs < program.mtimeMs)
        return limited(
          "kernel.older",
          `${server_version} answers, and it began before the kernel of this program was built`,
          OLDER_KERNEL,
          { version: server_version, commands: [`${BRAND.command} daemon stop`] },
        );
      return ok(
        "kernel.answers",
        `${server_version} answers, protocol ${theirs} (this program: ${own})`,
        { version: server_version, protocol: theirs, own },
      );
    },
  },
  {
    id: "sandbox",
    name: "Sandbox",
    look: async ({ env, signal }) => {
      const [program, words] = SANDBOX[process.platform] ?? [];
      if (program === undefined || words === undefined)
        return missing(
          "sandbox.none",
          `there is none for ${process.platform}`,
          "commands of a run are refused here",
          { system: process.platform },
        );
      const said = await answerOf(program, words, env, signal);
      if (said === LATE) return late("sandbox.late");
      return said === null
        ? missing(
            "sandbox.not_working",
            `${program} does not work`,
            SANDBOX_HELP[process.platform] ?? "commands of a run are refused without it",
            { program, system: process.platform },
          )
        : ok(
            "sandbox.works",
            `${program} works: commands of a run have no network and write only in the project`,
            { program },
          );
    },
  },
  {
    id: "programs",
    name: "Programs",
    look: async ({ env, kernel }) => {
      const hidden = await hiddenPrograms(TOOLS, env.PATH, await readSandbox(kernel.appHome));
      return hidden.length === 0
        ? ok("programs.ok", "commands of a run find what this terminal finds")
        : limited(
            "programs.hidden",
            `commands of a run do not find ${hidden.join(", ")}, which this terminal finds`,
            `${BRAND.command} sandbox open`,
            { programs: hidden, commands: [`${BRAND.command} sandbox open`] },
          );
    },
  },
  {
    id: "home",
    name: "App folder",
    look: async (around) => {
      const { appHome } = around.kernel;
      const shown = placeIn(around, appHome);
      const found = await lookAt(appHome);
      if (found === null)
        return (
          (await closedAbove(around, appHome)) ??
          ok("home.first_run", `${shown} begins with the first run`, { place: shown })
        );
      if (!found.isDirectory())
        return missing("home.not_folder", `${shown} is no folder`, "move that file away", {
          place: shown,
        });
      if ((found.mode & 0o077) === 0)
        return (
          (await closedPart(around, appHome)) ??
          ok("home.private", `${shown}, only for you`, { place: shown })
        );
      const command = `chmod 700 ${commandLine([appHome])}`;
      const next = around.isReport ? "take the rights of others from it: chmod 700" : command;
      return inOneLine(
        around,
        missing("home.open_to_others", `others may look into ${shown}`, next, {
          ...{ place: shown, commands: [command] },
        }),
      );
    },
  },
  {
    id: "space",
    name: "Free space",
    look: async ({ kernel }) => {
      const at = (await lookAt(kernel.appHome)) === null ? "/" : kernel.appHome;
      const { bavail, bsize } = await statfs(at);
      const free = (bavail * bsize) / GB;
      const gb = free.toFixed(0);
      const says = `${gb} GB`;
      const next = "make room: records and copies of projects need a few GB";
      return free >= 5 ? ok("space.ok", says, { gb }) : limited("space.low", says, next, { gb });
    },
  },
  {
    id: "measured",
    name: "Room for work",
    look: async ({ kernel }) =>
      kernel.hasHome
        ? measuredText(await (await kernel.owner()).call("ability.hardware", {}))
        : NOT_MEASURED,
  },
  {
    id: "switches",
    name: "Learning",
    look: async ({ kernel }) => {
      if (!kernel.hasHome) return ok("switches.off_first", "off until you switch it on");
      const switches = await (await kernel.system()).call("guards.killswitch_status", {});
      const { evolution_enabled, growth_enabled, fault } = switches;
      // A home has no such file until somebody switches learning on for the first time. Nothing is broken then.
      if (fault === "missing") return ok("switches.off_first", "off until you switch it on");
      if (fault !== null)
        return limited(
          "switches.fault",
          `everything is off: ${fault}`,
          "repair or remove config/killswitch.json",
          { fault },
        );
      const word = (isOn: boolean) => (isOn ? "on" : "off");
      return ok(
        "switches.on_off",
        `changes of itself ${word(evolution_enabled)}, new parts ${word(growth_enabled)}`,
        { changes: evolution_enabled, parts: growth_enabled },
      );
    },
  },
  {
    id: "own_parts",
    name: "Its own parts",
    look: async (around) => {
      const { kernel, isReport } = around;
      if (!kernel.hasHome) return ok("own_parts.none", "nothing has changed yet");
      const system = await kernel.system();
      const { troubles } = await system.call("kernel.health", {});
      const missing = await missingParts(system, kernel.appHome);
      const [gone] = missing;
      if (gone !== undefined) {
        const others = missing.length - 1 + troubles.length;
        const says = `${missingIs(gone, "en")}${others === 0 ? "" : ` (and ${others} more)`}`;
        const copy = copyKept(gone);
        const about = { part: gone.artifact_id, others };
        if (copy === null)
          return limited("own_parts.missing", says, missingWay(gone, "en"), {
            ...{ ...about, commands: [undoMissing(gone)] },
          });
        const next = isReport ? "copy the version that its folder has kept to live" : copy;
        return inOneLine(
          around,
          limited("own_parts.kept", says, next, { ...about, commands: [copy] }),
        );
      }
      const [first] = troubles;
      if (first === undefined) return ok("own_parts.in_order", "in order");
      const { code, artifact_id, candidate_id, detail } = first;
      const about = artifact_id ?? candidate_id ?? "the harness";
      const others = troubles.length - 1;
      const more = others === 0 ? "" : ` (and ${others} more)`;
      const commands = [
        `${BRAND.command} history --changes`,
        `${BRAND.command} evolve show CHANGE`,
      ] as const;
      return limited(
        "own_parts.trouble",
        `${about}: ${detail} (${code})${more}`,
        `${commands[0]} names the changes, and ${commands[1]} says how one stands`,
        { part: artifact_id ?? candidate_id, others, detail: `${detail} (${code})`, commands },
      );
    },
  },
  {
    id: "code",
    name: "Language servers",
    look: async ({ kernel }) => {
      const problem = await codeFileProblem(kernel.appHome);
      if (problem === null) return null;
      const says = `${CODE_FILE} does not count: ${codeFileWhyText(problem.why)}. No language server looks at changes`;
      const { why } = problem;
      return problem.of === "file"
        ? limited("code.wrong", says, "correct that file in the app folder, or take it away", {
            why,
          })
        : limited(
            "code.folder",
            says,
            "put a folder of yours there that nobody else can change: chmod go-w",
            { why },
          );
    },
  },
  { id: "servers", name: "Tool servers", look: serversAnswer },
  { id: "network", name: "Network", look: networkAnswer },
  { id: "models", name: "Models", look: modelsAnswer },
  { id: "ability", name: "Its changes here", look: abilityAnswer },
  { id: "tokens", name: "Count of tokens", look: tokensAnswer },
  {
    id: "keys",
    name: "Keys",
    look: async ({ kernel, isReport }) => {
      const { providers } = await readModels(kernel.appHome);
      const names = providers.flatMap((provider) =>
        keysOf(provider).map((secret) => ({ id: provider.id, secret })),
      );
      if (names.length === 0) return ok("keys.none_needed", "no provider needs one");
      const set = `${BRAND.command} key set NAME`;
      if (!kernel.hasHome)
        return limited("keys.none_stored", "none is stored yet", set, { commands: [set] });
      const system = await kernel.system();
      const absent: { name: string; provider: string }[] = [];
      for (const { id, secret } of names) {
        const { is_set } = await system.call("trust.secret_status", { name: secret });
        if (!is_set) absent.push({ name: secret, provider: id });
      }
      const shown = absent.map(({ name, provider }) => `${name} (for ${provider})`).join(", ");
      return absent.length === 0
        ? ok("keys.stored", `${names.length} stored in the kernel`, { keys: names.length })
        : limited(
            "keys.missing",
            `missing: ${isReport ? count(absent.length, "key") : shown}`,
            set,
            { keys: absent, commands: [set] },
          );
    },
  },
];

/** One harmless command inside of the wall, the same way the kernel builds it. */
const SANDBOX: Partial<Record<NodeJS.Platform, readonly [string, readonly string[]]>> = {
  darwin: [
    "/usr/bin/sandbox-exec",
    ["-p", "(version 1)(allow default)(deny network*)", "/usr/bin/true"],
  ],
  linux: [
    "bwrap",
    ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-all", "--", "true"],
  ],
};
const SANDBOX_HELP: Partial<Record<NodeJS.Platform, string>> = {
  linux: "install bubblewrap, and allow it to make user namespaces",
};

/** All checks in their order. One that breaks is a finding too, and the others go on. */
export async function findingsOf(around: Around): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const { id, name, look } of CHECKS) {
    around.signal.throwIfAborted();
    try {
      const answer = await look(around);
      if (answer === null) continue;
      const { values, ...said } = answer;
      findings.push({ id, name, ...said, ...(around.isReport ? {} : about([values])) });
    } catch (error) {
      around.signal.throwIfAborted();
      // The words of an error can quote a file of the person. A report has its code.
      const [says, next] = around.isReport
        ? [`it broke: ${codeOf(error)}`, `the terminal says why: ${BRAND.command} doctor`]
        : [messageOf(error), "see the message"];
      const key = `${id}.failed`;
      findings.push({ id, name, state: "missing", says, key, next, next_key: `${key}.next` });
    }
  }
  return findings;
}

/** The servers of the person for which files of a project can decide which program starts. No line without one. */
async function serversAnswer({ kernel, isReport }: Around): Promise<Answer | null> {
  const [{ NOT_THE_PROJECT, npxWord }, { readOwn }] = await Promise.all([
    import("@harness/mcp"),
    import("@harness/importers"),
  ]);
  // They start in every project, and none lies in the app folder.
  const words = (await readOwn(kernel.appHome)).servers.flatMap(({ settings }) => {
    const word = npxWord(settings, kernel.appHome);
    return word === null ? [] : [{ name: settings.name, word }];
  });
  if (words.length === 0) return null;
  const programs = [...new Set(words.map(({ word }) => word))];
  const behind = programs.join(" or ");
  const servers = words.map(({ name }) => name);
  const names = isReport ? count(words.length, "server") : servers.join(", ");
  return limited(
    "servers.npx",
    `npx looks into the project first, so files of a project can decide which program starts: ${names}`,
    `write ${NOT_THE_PROJECT} right behind ${behind} in config/mcp.json, unless the server needs a package or a registry of the project`,
    { servers, programs, option: NOT_THE_PROJECT },
  );
}

/** No line when nobody has said anything about a proxy. The variables are named and their addresses are not: one of them can hold a password. */
async function networkAnswer({ env, kernel, isReport }: Around): Promise<Answer | null> {
  let company: Awaited<ReturnType<typeof readCompany>>;
  try {
    company = await readCompany(kernel.appHome);
  } catch (error) {
    return limited(
      "network.wrong",
      `${messageOf(error)}. Until then no provider elsewhere, no page, no search and no tool server elsewhere is asked`,
      `correct ${NETWORK_FILE} in the app folder, or take it away`,
      error instanceof NetworkFileWrong
        ? { why: error.why }
        : { why: null, detail: messageOf(error) },
    );
  }
  const { proxy, passwordKey, ca } = company;
  if (proxy !== undefined) {
    const place = `${proxy.host}:${proxy.port}`;
    const at = isReport ? "" : ` ${place}`;
    const values = { proxy: place, has_certificates: ca !== undefined };
    const also = ca === undefined ? "" : ", and its certificates count too";
    if (passwordKey !== undefined) {
      const key = kernel.hasHome
        ? await (await kernel.system()).call("trust.secret_status", { name: passwordKey })
        : null;
      // The kernel asks no program for it, because every request would wait for that.
      if (key?.is_set !== true || key.from_command === true)
        return limited(
          "network.key",
          "your proxy wants a password, and the key that password_key names is not stored. Until then no provider elsewhere is asked",
          `${BRAND.command} key set NAME, with that name`,
          { commands: [`${BRAND.command} key set NAME`] },
        );
      return ok(
        "network.password",
        `requests to providers go through your proxy${at} with its password${also}. Pages, searches, the radar and tool servers without a sign-in do not, because only the kernel has it`,
        values,
      );
    }
    const what = "providers, pages, searches, the radar and tool servers with an address";
    const names =
      proxy.takesNames === true
        ? ". A page whose name is unknown here is looked up there, so nobody here judges its address"
        : "";
    return ok("network.proxy", `${what} go through your proxy${at}${also}${names}`, {
      ...{ ...values, takes_names: proxy.takesNames === true },
    });
  }
  const named = proxyVariables(env);
  if (named.length > 0)
    return limited(
      "network.environment",
      `${named.join(", ")} stands in the environment and is not used`,
      `if you need a proxy, write {"proxy": "http://HOST:PORT"} into ${NETWORK_FILE} of the app folder`,
      { variables: named },
    );
  return ca === undefined
    ? null
    : ok("network.certificates", "the certificates of your company count beside the others");
}

async function modelsAnswer({ kernel, asksServers, isReport, signal }: Around): Promise<Answer> {
  const settings = await readModels(kernel.appHome);
  if (settings.default !== null)
    return ok(
      "models.chosen",
      `${isReport ? "a model" : settings.default} is used, ${known(settings)}`,
      { model: settings.default, ...knownIn(settings) },
    );
  if (settings.providers.length > 0)
    return limited(
      "models.none_chosen",
      `${known(settings)}, none is chosen`,
      `${BRAND.command} models use PROVIDER/MODEL`,
      { ...knownIn(settings), commands: [`${BRAND.command} models use PROVIDER/MODEL`] },
    );
  const offline = `${BRAND.command} demo --offline`;
  const demo = `${offline} needs none`;
  const find = `${BRAND.command} models find`;
  if (!asksServers) return limited("models.none", "none is set up", demo, { commands: [offline] });
  const servers = await askPorts(settings.ask_ports, signal);
  if (servers.length === 0)
    return limited(
      "models.no_server",
      "none is set up, and no model server answers on this computer",
      `start Ollama, LM Studio, llama.cpp or another server, then: ${find}. ${demo}`,
      { commands: [find, offline] },
    );
  const places = servers.map(({ port, models, needsKey }) =>
    needsKey ? `port ${port} (wants a key)` : `port ${port} (${models.length})`,
  );
  return limited(
    "models.server_answers",
    `none is set up, but a server answers: ${places.join(", ")}`,
    find,
    {
      servers: servers.map(({ port, models, needsKey }) => ({
        ...{ port, models: models.length, needs_key: needsKey },
      })),
      commands: [find],
    },
  );
}

/** Which changes of the harness the chosen model may propose. It works on projects at every level, so nothing is missing here. */
async function abilityAnswer({ kernel, asksServers, isReport, signal }: Around): Promise<Answer> {
  const settings = await readModels(kernel.appHome);
  const name = settings.default;
  if (name === null) return ok("ability.no_model", "no model is chosen, so none proposes any");
  const measure = `${BRAND.command} bench model ${isReport ? "PROVIDER/MODEL" : name}`;
  if (!asksServers)
    return ok("ability.not_looked", `not looked at. ${BRAND.command} models says it`, {
      commands: [`${BRAND.command} models`],
    });
  const chosen = settings.providers.flatMap((provider) => {
    const models = provider.models.filter(({ id }) => `${provider.id}/${id}` === name);
    return models.length === 0 ? [] : [{ ...provider, models }];
  });
  const levels = await levelsOf({ ...settings, providers: chosen }, kernel, signal);
  const level = levels.get(name);
  if (level === undefined)
    return limited("ability.unmeasured", "none: nobody has measured the model", measure, {
      commands: [measure],
    });
  const values = { level: level.level, reason: level.reason, held_by: level.held_by };
  return level.reason === "measured"
    ? ok("ability.measured", levelText(level), values)
    : limited("ability.level", levelText(level), measure, { ...values, commands: [measure] });
}

/** Only when a better count would have helped and nobody has switched it on. It is said, and switched on by nobody here. */
async function tokensAnswer({ kernel, isReport }: Around): Promise<Answer | null> {
  const { default: name, providers } = await readModels(kernel.appHome);
  const found = name === null ? null : findModel(providers, name);
  if (found === null) return null;
  const chosen = { providers: [{ ...found.provider, models: [found.model] }] };
  const [told] = await tokensOf(chosen, kernel);
  if (told === undefined || told.worth_it === 0 || told.is_switched_on || told.why === "exact")
    return null;
  const model = isReport ? "PROVIDER/MODEL" : told.name;
  return limited(
    "tokens.worth_it",
    `${count(told.worth_it, "time")} in 30 days the plain count was in the way, and a better one is switched off`,
    `${BRAND.command} models tokens ${model}`,
    { times: told.worth_it, commands: [`${BRAND.command} models tokens ${model}`] },
  );
}

const knownIn = ({ providers }: ModelsFile) => ({
  models: providers.reduce((sum, { models }) => sum + models.length, 0),
  providers: providers.length,
});
function known(file: ModelsFile): string {
  const { models, providers } = knownIn(file);
  return `${models} known from ${providers} ${providers === 1 ? "provider" : "providers"}`;
}

/** The first line that a program answers, `LATE` when it was stopped because it took too long, or null when it does not start or fails. */
async function answerOf(
  program: string,
  words: readonly string[],
  env: Around["env"],
  signal: AbortSignal,
): Promise<string | null | typeof LATE> {
  try {
    const { stdout } = await run(program, [...words], {
      timeout: WAIT_MS,
      // Only a question was asked, and one that hears no friendly word would hold up all the others.
      killSignal: "SIGKILL",
      signal,
      // A program for a short question gets nothing of the environment but the places of programs.
      env: { PATH: env.PATH ?? "/usr/bin:/bin", HOME: env.HOME ?? "/" },
    });
    return stdout.split("\n")[0] ?? "";
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof Error)) throw error;
    // Node stops it only when its time is over. Not there, not allowed, or ended with an error is all the same for this question.
    return "killed" in error && error.killed === true ? LATE : null;
  }
}
