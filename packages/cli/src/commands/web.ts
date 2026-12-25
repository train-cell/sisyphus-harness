/**
 * `web`: the page that follows, reviews and approves a run, on this computer only (plan Appendix C, H13). Everything that the page can do
 * goes through the same functions as in the terminal. The code for signing in stands in the terminal and nowhere else.
 */
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { createInterface } from "node:readline";
import type { CommandLine, HomeOptions, Ports, Site, WebOptions, WebServer } from "@harness/bff";
import { DEFAULT_PORT } from "@harness/bff/wire";
import { isForOutside } from "@harness/orchestrator";
import { BRAND, type KernelClient } from "@harness/protocol";
import { numberOf, textOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import type { Io } from "../io.ts";
import { appHomeOf, KernelDoor } from "../kernel.ts";
import { findRun } from "../runs.ts";
import { siteOf } from "../web/site.ts";
import { askForRun } from "../work/ask-for-run.ts";
import { type FoundProject, ManyProjects, projectAt } from "../work/project.ts";
import { runsText } from "./history.ts";

const MOST_NAMED = 50;
const LAST_LOOK_MS = 2_000;
/** So long the files are compared for the page, which waits a little longer. */
const LOOK_MS = 45_000;

/** The port of the home-network address when none is given. */
const HOME_PORT = 7421;

export const web: Command = {
  name: "web",
  places: ["RUN?"],
  options: {
    port: { type: "string" },
    project: { type: "string", short: "C" },
    "print-code": { type: "boolean" },
    "home-lan": { type: "string" },
    "home-port": { type: "string" },
    cert: { type: "string" },
    key: { type: "string" },
  },
  summary: "follow, review and approve a run in the browser, on this computer only",
  help: `RUN opens the page at this run. It is an ID, the beginning of one, or "last".
  --port N            the port (${DEFAULT_PORT}). 0 takes a free one
  -C, --project DIR   the page sees only this project. Without it, it sees all runs, and begins new ones in the folder you are in
  --print-code        show the code for signing in also where there is no terminal, for example in a script
  --home-lan ADDR     also open the mobile routes, over HTTPS, on this one private address of this computer (for example 192.168.1.20)
  --home-port N       the port of that address (${HOME_PORT}). 0 takes a free one
  --cert FILE         the certificate for that address, as PEM (needed with --home-lan)
  --key FILE          its private key, as PEM (needed with --home-lan)

The page asks for the code that stands here. A code is good for one browser and for ten minutes. Enter shows another one.
Ctrl-C closes the page and signs every browser out. Runs that work in the background go on.`,
  run: serve,
};

async function serve(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const named = textOf(given, "project");
  const found = await projectFor(named, io);
  const typed = given.places[0];
  const runId = typed === undefined ? null : await findRun(await kernel.system(), typed);
  // A kernel that cannot start is better noticed here than in the browser.
  await kernel.owner();
  const showsCode = io.stderr.isTTY === true || given.options["print-code"] === true;
  const only = named === undefined ? undefined : found?.ref.project_id;
  // Only this command needs the server, so no other one waits for its files.
  const { PAGE_FOLDER, readPage, startWeb } = await import("@harness/bff");
  // The list has this command in it, so it is read here and not at the top.
  const { COMMANDS } = await import("../commands.ts");
  let server: WebServer | null = null;
  const grant = { projects: only === undefined ? null : new Set([only]) };
  const showCode = () => {
    if (showsCode && server !== null)
      output.note(`${look.quiet("code for the page:")} ${look.strong(server.code(grant))}`);
  };
  const home = await homeOf(given);
  // The setup of the person, and the memory program of the page: a program starts with its first question and ends with the page.
  const site = siteOf(appHomeOf(io.env), { env: io.env, root: found?.ref.root ?? null });
  server = await open(startWeb, {
    ports: { ...portsOf(io, found, site), commands: linesOf(COMMANDS) },
    page: await readPage(PAGE_FOLDER),
    port: portIn(given),
    ...(home === undefined ? {} : { home: home.options }),
    onSignIn: () => output.note(look.quiet("· a browser has signed in. Enter shows another code")),
  });
  if (home !== undefined && server.homeOrigin !== null)
    output.note(
      look.quiet(`· on the home network: ${server.homeOrigin} (${home.name}), mobile routes only`),
    );
  const url = `${server.origin}${runId === null ? "/" : `/runs/${runId}`}`;
  try {
    output.result({ url }, () => `${look.good("✓")} the page is open at ${look.strong(url)}`);
    showCode();
    if (!showsCode)
      output.note(
        "nobody can read a code here, so nobody can sign in. See: web --help, --print-code",
      );
    await untilStopped(io, showCode);
  } finally {
    await server.close();
    await site.close();
  }
  output.note(look.quiet(`· the page is closed. ${await stillOpen(invocation, only)}`));
  return EXIT.success;
}

/**
 * The home-network listener, only when the person asks for it: one private address of this computer, which the BFF checks by its rules
 * (a refusal names its rule), and the certificate and key that the person gives. The server makes no certificate of its own.
 */
async function homeOf(
  given: Invocation["given"],
): Promise<{ options: HomeOptions; name: string } | undefined> {
  const requested = textOf(given, "home-lan");
  const certFile = textOf(given, "cert");
  const keyFile = textOf(given, "key");
  if (requested === undefined) {
    if (
      certFile !== undefined ||
      keyFile !== undefined ||
      numberOf(given, "home-port") !== undefined
    )
      throw new UsageError(
        "--cert, --key and --home-port go with --home-lan, which names the address",
      );
    return undefined;
  }
  if (certFile === undefined || keyFile === undefined)
    throw new UsageError(
      "--home-lan needs --cert and --key: the certificate and its key, as PEM files",
    );
  const port = numberOf(given, "home-port") ?? HOME_PORT;
  if (port > 65_535) throw new UsageError("--home-port takes a number up to 65535");
  const { chooseHomeAddress, HomeAddressError } = await import("@harness/bff");
  let choice: { address: string; name: string };
  try {
    choice = chooseHomeAddress(requested, networkInterfaces());
  } catch (error) {
    if (error instanceof HomeAddressError) throw new UsageError(`${error.message} (${error.code})`);
    throw error;
  }
  let cert: string;
  let key: string;
  try {
    cert = await readFile(certFile, "utf8");
    key = await readFile(keyFile, "utf8");
  } catch {
    throw new UsageError("--cert and --key have to be PEM files that this computer can read");
  }
  return { options: { address: choice.address, port, cert, key }, name: choice.name };
}

/** What has not ended when the page is closed. Whoever has pressed Ctrl-C does not wait long for it. */
async function stillOpen({ kernel, look }: Invocation, projectId?: string): Promise<string> {
  try {
    // The kernel chooses, so that runs of other projects take no place in the list.
    const asked = {
      open: true,
      origin_id: "user" as const,
      ...(projectId === undefined ? {} : { project_id: projectId }),
      limit: MOST_NAMED,
    };
    const owner = await kernel.owner();
    const { runs } = await owner.call("run.list", asked, { deadlineMs: LAST_LOOK_MS });
    if (runs.length === 0) return "Every run has ended";
    return `These runs have not ended:\n${runsText(runs, look)}`;
  } catch {
    // intentionally ignored: the page is closed all the same, and without the kernel nobody knows which runs there are
    return "Runs that work in the background go on";
  }
}

function portIn(given: Invocation["given"]): number {
  const port = numberOf(given, "port") ?? DEFAULT_PORT;
  if (port > 65_535) throw new UsageError("--port takes a number up to 65535");
  return port;
}

async function open(
  start: (options: WebOptions) => Promise<WebServer>,
  options: WebOptions,
): Promise<WebServer> {
  try {
    return await start(options);
  } catch (error) {
    const code = codeOf(error);
    if (code !== "EADDRINUSE" && code !== "EACCES") throw error;
    throw new NotAvailable(
      `port ${options.port} is not free. Is the page open already? Another one: ${BRAND.command} web --port 0`,
    );
  }
}

/** Where the page can begin runs. A folder that is no project is no reason not to show the page. */
async function projectFor(named: string | undefined, io: Io): Promise<FoundProject | null> {
  try {
    return await projectAt(named ?? io.cwd, io.env);
  } catch (error) {
    if (named === undefined && error instanceof ManyProjects) return null;
    throw error;
  }
}

/** Waits for Ctrl-C. Each line that is typed asks for another code. */
async function untilStopped(io: Io, onLine: () => void): Promise<void> {
  const lines = createInterface({ input: io.stdin, terminal: false });
  lines.on("line", onLine);
  try {
    await new Promise<void>((done) => {
      if (io.interrupted.aborted) done();
      io.interrupted.addEventListener("abort", () => done(), { once: true });
    });
  } finally {
    lines.close();
  }
}

const linesOf = (commands: readonly Command[]): CommandLine[] =>
  commands
    .filter(({ isHidden }) => isHidden !== true)
    .map(({ name, places, summary }) => ({ name, places, summary }));

function portsOf(io: Io, found: FoundProject | null, site: Site): Ports {
  return {
    // Each session has a connection of its own, and it ends with the session.
    openKernel: () => new KernelDoor(io.env).owner(),
    command: BRAND.command,
    project:
      found === null
        ? null
        : { id: found.ref.project_id, name: found.ref.display_name, branch: found.branch },
    root: found === null ? null : found.ref.root,
    // The setup of the person (models, providers, persona), read and written with the command's own rules.
    site,
    branch: ({ session_id }) => branchOf(io, session_id),
    needsTerminal: ({ contract }) => isForOutside(contract.privacy),
    // The system connection is the runtime of this person. The page reads and writes the ledger through it.
    openSystem: () => new KernelDoor(io.env).system(),
    begin:
      found === null
        ? null
        : ({ goal, mode }) =>
            askForRun(io, found.ref.root, ["--mode", mode.replaceAll("_", "-")], goal),
    // A message to a session goes on in it: the same run command, with the session given.
    ...(found === null
      ? {}
      : {
          continueRun: ({ session_id, goal }) =>
            askForRun(io, found.ref.root, ["--session", session_id], goal),
        }),
    talk: talkTo(io),
    changes: async ({ contract }, written, signal) => {
      // No other command waits for the files of the interface in the terminal.
      const [{ Before }, { whyOf }] = await Promise.all([
        import("../tui/changes.ts"),
        import("../tui/once-more.ts"),
      ]);
      const { project, base_revision } = contract;
      const late = AbortSignal.timeout(LOOK_MS);
      const until = AbortSignal.any([signal, late]);
      try {
        return await Before.clean(project.root, base_revision, until).changes(written);
      } catch (error) {
        const why = late.aborted ? `it takes longer than ${LOOK_MS / 1_000} s` : whyOf(error);
        throw new NotAvailable(`the files of the project cannot be read: ${why}`);
      }
    },
  };
}

/** What the terminal says to a session too. Its own connection each time: one that was kept would not survive another kernel. */
function talkTo(io: Io): NonNullable<Ports["talk"]> {
  const withSystem = async <T>(act: (system: KernelClient) => Promise<T>): Promise<T> => {
    const kernel = new KernelDoor(io.env);
    try {
      return await act(await kernel.system());
    } finally {
      await kernel.close();
    }
  };
  return {
    steer: ({ session_id, run_id, text, key }) =>
      withSystem(async (system) => {
        const { SessionMessages } = await import("@harness/runtime");
        const messages = new SessionMessages(system, session_id);
        const sent = await messages.steer(run_id, text, key);
        // A run that had ended leaves them unread, and nobody else would read them.
        return sent.kind === "steer" || !(await messages.withdraw(sent.id));
      }),
    unread: ({ session_id, run_id }) =>
      withSystem(async (system) => {
        const { SessionMessages } = await import("@harness/runtime");
        const waiting = await new SessionMessages(system, session_id).waiting();
        return waiting.flatMap((message) =>
          message.kind === "steer" && message.runId === run_id
            ? [{ message_id: message.id, text: message.text }]
            : [],
        );
      }),
    forget: ({ session_id, run_id, message_id }) =>
      withSystem(async (system) => {
        const { SessionMessages } = await import("@harness/runtime");
        const messages = new SessionMessages(system, session_id);
        const isOfRun = (await messages.waiting()).some(
          (one) => one.kind === "steer" && one.runId === run_id && one.id === message_id,
        );
        return isOfRun && (await messages.withdraw(message_id));
      }),
    compact: ({ session_id, key }) =>
      withSystem(async (system) => {
        const { ShortenWishes } = await import("@harness/runtime");
        await new ShortenWishes(system, session_id).ask(key);
      }),
  };
}

/** Its own connection each time: one that was kept would not survive another kernel. */
async function branchOf(io: Io, session_id: string): Promise<string | null> {
  const kernel = new KernelDoor(io.env);
  try {
    const system = await kernel.system();
    return (await system.call("ledger.session_get", { session_id })).git_branch ?? null;
  } finally {
    await kernel.close();
  }
}
