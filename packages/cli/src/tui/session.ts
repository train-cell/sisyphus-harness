/** The interface from its first line to its last: whatever ends it, the terminal comes back first and the work is ended in order after it. */
import process from "node:process";
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Invocation } from "../command.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { shortId } from "../runs.ts";
import { Desk, type Front, type SeenDesk } from "./desk.ts";
import { type Ending, guard } from "./guard.ts";
import { type Preferences, preferencesOf, readTerminalSettings } from "./settings.ts";
import { colorsOf } from "./theme.ts";
import { View } from "./view.ts";

/** So long a task that is stopped may take for its record before the program ends without it. */
const PATIENCE_MS = 10_000;
/** What still works then has so long to see that its kernel connection is closed. */
const LAST_MS = 500;

interface Surface extends Front {
  attach(desk: SeenDesk): void;
  start(): void;
  stop(): void;
  interrupt(): void;
  /** Reads what Tab can complete. */
  offer?(root: string): Promise<void>;
}

type End = Ending | { readonly why: "left" };

export async function openInterface(invocation: Invocation): Promise<ExitCode> {
  const { given, io, kernel } = invocation;
  const preferences = preferencesOf(given, io.env, await readTerminalSettings(kernel.appHome));
  const { promise: ended, resolve: end } = Promise.withResolvers<End>();
  const { promise: isHurried, resolve: hurry } = Promise.withResolvers<false>();
  const view = new View();
  const front = await surfaceOf(invocation, preferences, view, end);
  const folder = textOf(given, "project");
  const desk = new Desk({ io, kernel, view, front, folder, model: undefined });
  front.attach(desk);
  let isEnding = false;
  const release = guard(
    { program: process, stdin: io.stdin, stdout: io.stdout, stderr: io.stderr },
    {
      onInterrupt: () => (isEnding ? hurry(false) : front.interrupt()),
      onEnd: end,
      onWarning: ({ message }) => view.note(message, "warn"),
    },
  );
  try {
    front.start();
    void desk
      .open(textOf(given, "session"))
      .then(() => front.offer?.(desk.facts?.project?.ref.root ?? io.cwd))
      .catch((error: unknown) => end({ why: "broken", error }));
    const ending = await ended;
    isEnding = true;
    front.stop();
    return await close(invocation, desk, ending, isHurried);
  } finally {
    front.stop();
    release();
  }
}

async function surfaceOf(
  { given, io }: Invocation,
  preferences: Preferences,
  view: View,
  end: (ending: End) => void,
): Promise<Surface> {
  const onLeave = () => end({ why: "left" });
  if (given.plain || io.env.TERM === "dumb") {
    const { Plain } = await import("./plain.ts");
    const write = (text: string) => void io.stdout.write(text);
    return new Plain({ stdin: io.stdin, write, view, onLeave });
  }
  const [{ Screen }, { ProcessTerminal }] = await Promise.all([
    import("./screen/screen.ts"),
    import("@earendil-works/pi-tui"),
  ]);
  // In raw mode a person cannot end the input. When it ends, the terminal has gone.
  io.stdin.once("end", () => end({ why: "gone" }));
  return new Screen({
    terminal: new ProcessTerminal(),
    view,
    colors: colorsOf(io),
    preferences,
    onLeave,
    onCrash: (error) => end({ why: "broken", error }),
  });
}

/** The terminal is the one of the shell again. What works here comes to its end, and the last lines say how to go on. */
async function close(
  { output }: Invocation,
  desk: Desk,
  ending: End,
  isHurried: Promise<false>,
): Promise<ExitCode> {
  const { task, sessionId } = desk;
  const run = task?.known?.runId;
  const id = run === undefined ? null : shortId({ run_id: run });
  const isCut = task !== null && task.how === "here";
  if (isCut) output.note("· the task is stopped, and its record is finished. Ctrl-C does not wait");
  const isOver = await Promise.race([desk.close(PATIENCE_MS), isHurried]);
  if (!isOver) {
    // Its work here could keep the program. The timer itself does not.
    setTimeout(() => process.exit(EXIT.interrupted), LAST_MS).unref();
    if (id !== null)
      output.note(`! it was cut off. To go on with it: ${BRAND.command} resume ${id}`);
  } else if (task !== null && !isCut && id !== null)
    output.note(`· the run goes on without this screen: ${BRAND.command} watch ${id}`);
  if (sessionId !== null)
    output.note(`· to go on with this conversation: ${BRAND.command} tui --session ${sessionId}`);
  if (ending.why === "broken") throw ending.error;
  return isCut || ending.why !== "left" ? EXIT.interrupted : EXIT.success;
}
