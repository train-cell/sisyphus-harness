/**
 * `web`: the page that follows, reviews and approves a run, on this computer only (plan Appendix C, H13). Everything that the page can do
 * goes through the same functions as in the terminal. The code for signing in stands in the terminal and nowhere else.
 */
import { createInterface } from "node:readline";
import { PassThrough, Readable } from "node:stream";
import type { Ports, WebOptions, WebServer } from "@harness/bff";
import { type Begun, DEFAULT_PORT, type NewRun } from "@harness/bff/wire";
import { isForOutside } from "@harness/orchestrator";
import { BRAND } from "@harness/protocol";
import { numberOf, readArguments, textOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { type Io, readAll } from "../io.ts";
import { KernelDoor } from "../kernel.ts";
import { Output } from "../output.ts";
import { findRun } from "../runs.ts";
import { lookOf } from "../show/look.ts";
import { type FoundProject, ManyProjects, projectAt } from "../work/project.ts";
import { runsText } from "./history.ts";
import { run } from "./run.ts";

const ANSWER_BYTES = 1 << 20;
const MOST_NAMED = 50;
const LAST_LOOK_MS = 2_000;
/** So long the files are compared for the page, which waits a little longer. */
const LOOK_MS = 45_000;

export const web: Command = {
  name: "web",
  places: ["RUN?"],
  options: {
    port: { type: "string" },
    project: { type: "string", short: "C" },
    "print-code": { type: "boolean" },
  },
  summary: "follow, review and approve a run in the browser, on this computer only",
  help: `RUN opens the page at this run. It is an ID, the beginning of one, or "last".
  --port N            the port (${DEFAULT_PORT}). 0 takes a free one
  -C, --project DIR   the page sees only this project. Without it, it sees all runs, and begins new ones in the folder you are in
  --print-code        show the code for signing in also where there is no terminal, for example in a script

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
  let server: WebServer | null = null;
  const grant = { projects: only === undefined ? null : new Set([only]) };
  const showCode = () => {
    if (showsCode && server !== null)
      output.note(`${look.quiet("code for the page:")} ${look.strong(server.code(grant))}`);
  };
  server = await open(startWeb, {
    ports: portsOf(io, found),
    page: await readPage(PAGE_FOLDER),
    port: portIn(given),
    onSignIn: () => output.note(look.quiet("· a browser has signed in. Enter shows another code")),
  });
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
  }
  output.note(look.quiet(`· the page is closed. ${await stillOpen(invocation, only)}`));
  return EXIT.success;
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

function portsOf(io: Io, found: FoundProject | null): Ports {
  return {
    // Each session has a connection of its own, and it ends with the session.
    openKernel: () => new KernelDoor(io.env).owner(),
    command: BRAND.command,
    project:
      found === null
        ? null
        : { id: found.ref.project_id, name: found.ref.display_name, branch: found.branch },
    branch: ({ session_id }) => branchOf(io, session_id),
    needsTerminal: ({ contract }) => isForOutside(contract.privacy),
    begin: found === null ? null : (wish) => begin(io, found.ref.root, wish),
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

/** The same as `run --detach` in a terminal, with the same checks before it and the same program that works on it. */
async function begin(io: Io, root: string, wish: Omit<NewRun, "command_id">): Promise<Begun> {
  const mode = wish.mode.replaceAll("_", "-");
  const given = readArguments(run, ["--detach", "--json", "--project", root, "--mode", mode, "-"]);
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  const own: Io = {
    stdin: Readable.from([Buffer.from(wish.goal)]),
    stdout,
    stderr: stderr.resume(),
    env: io.env,
    cwd: root,
    interrupted: io.interrupted,
  };
  const output = new Output("json", stdout, stderr, io.env.HOME);
  const kernel = new KernelDoor(io.env);
  try {
    await run.run({ given, io: own, output, kernel, look: lookOf(own, true) });
  } finally {
    await kernel.close();
    stdout.end();
  }
  const answer = await readAll({ ...own, stdin: stdout }, ANSWER_BYTES);
  const { run_id, session_id } = JSON.parse(answer?.toString("utf8") ?? "") as Begun;
  return { run_id, session_id };
}
