/** The interface from its first line to its last: whatever ends it, the terminal comes back first and the work is ended in order after it. */

import { stat } from "node:fs/promises";
import process from "node:process";
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools";
import { textOf } from "../arguments.ts";
import { messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import type { KernelDoor } from "../kernel.ts";
import { readNames } from "../names.ts";
import { shortId } from "../runs.ts";
import { colorsOf } from "../show/palette.ts";
import { copied, copyProgram } from "./clipboard.ts";
import { Desk, type Front, type SeenDesk } from "./desk.ts";
import { type Ending, guard } from "./guard.ts";
import {
  LINE_FILE,
  LineCommand,
  lineFacts,
  type OwnLine,
  readLineCommand,
} from "./line-command.ts";
import { noticeOf } from "./notice.ts";
import { edited } from "./own-editor.ts";
import { askTerminal, type PictureTerminal } from "./picture/ask.ts";
import { changesOf, colorChanges } from "./reload.ts";
import {
  linksOn,
  type Preferences,
  preferencesOf,
  readTerminalSettings,
  type TerminalSettings,
} from "./settings.ts";
import { readTheme } from "./theme-files.ts";
import { type Draws, View } from "./view.ts";

/** So long a task that is stopped may take for its record before the program ends without it. */
const PATIENCE_MS = 10_000;
/** What still works then has so long to see that its kernel connection is closed. */
const LAST_MS = 500;
const AWAKE_MS = 100;

interface Surface extends Front {
  attach(desk: SeenDesk): void;
  start(): void;
  stop(): void;
  interrupt(): void;
  /** Waits for keys that are still on their way, so that the shell does not get them. */
  drain?(): Promise<void>;
}

type End = Ending | { readonly why: "left" };

export async function openInterface(invocation: Invocation): Promise<ExitCode> {
  const { given, io, kernel } = invocation;
  const folder = textOf(given, "project");
  if (folder !== undefined && !(await isFolder(folder)))
    throw new UsageError(`${folder} is no folder`);
  let terminal = await readTerminalSettings(kernel.appHome);
  const preferences = preferencesOf(given, io.env, terminal);
  const { promise: ended, resolve: end } = Promise.withResolvers<End>();
  const { promise: isHurried, resolve: hurry } = Promise.withResolvers<false>();
  const view = new View(undefined, languageOf(io.env));
  view.details = terminal.details;
  view.vim = terminal.vim;
  try {
    view.palette = await readTheme(kernel.appHome, terminal.theme);
  } catch (error) {
    // Nobody is kept from their work by a color.
    view.note(messageOf(error), "warn");
  }
  view.guesses = terminal.guess;
  const isPlain = given.plain || io.env.TERM === "dumb";
  // A link is a sequence of signs, and here nothing but words is written.
  view.links = !isPlain && linksOn(terminal.links, io.env);
  let own = await readLineCommand(kernel.appHome);
  const over = new AbortController();
  const front = await (isPlain ? plainOf : screenOf)(
    invocation,
    preferences,
    terminal,
    view,
    end,
    over.signal,
  );
  const desk = new Desk({
    io,
    kernel,
    view,
    front,
    folder,
    model: undefined,
    keys: terminal.keys,
    reload: async () => {
      const now = await readTerminalSettings(kernel.appHome);
      const palette = await readTheme(kernel.appHome, now.theme);
      // These commands count at once and stand in the file too.
      const said = { details: view.details, vim: view.vim, guess: view.guesses };
      const theme = view.palette?.name ?? "none";
      const settings = [
        ...changesOf({ ...terminal, ...said, theme }, now),
        ...colorChanges(view.palette, palette),
      ];
      view.palette = palette;
      terminal = now;
      view.details = now.details;
      view.vim = now.vim;
      view.guesses = now.guess;
      view.links = !isPlain && linksOn(now.links, io.env);
      front.use?.(now, preferencesOf(given, io.env, now));
      const [before, line] = [own, await readLineCommand(kernel.appHome)];
      if (lineText(before) === lineText(line)) return { settings, keys: now.keys };
      own = line;
      await asks?.stop();
      askForLine();
      const another = { name: LINE_FILE, before: lineText(before), now: lineText(line) };
      return { settings: [...settings, { ...another, isLater: false }], keys: now.keys };
    },
    notify: (turn, elapsedMs) => {
      const text = noticeOf(
        {
          setting: terminal.notice,
          elapsedMs,
          isPlain,
          isJson: false,
          hasTerminal: io.stdout.isTTY === true,
          env: io.env,
        },
        turn,
      );
      if (text !== "") io.stdout.write(text);
    },
    copy: (text) =>
      copied(text, {
        program: copyProgram(io.env),
        env: io.env,
        write: isPlain || io.stdout.isTTY !== true ? null : (piece) => io.stdout.write(piece),
      }),
  });
  front.attach(desk);
  let asks = null as LineCommand | null;
  const askForLine = () => {
    front.ownLine?.(null);
    // Where no line can stand, nothing is started for one.
    asks =
      own === null || front.ownLine === undefined
        ? null
        : new LineCommand({
            ...own,
            env: io.env,
            facts: () => lineFacts(desk),
            onLine: (line) => front.ownLine?.(line),
            onFault: (why) => view.note(why, "warn"),
          });
    asks?.start();
  };
  let isEnding = false;
  const release = guard(
    { program: process, stdin: io.stdin, stdout: io.stdout, stderr: io.stderr },
    {
      isRaw: !isPlain,
      onInterrupt: () => (isEnding ? hurry(false) : front.interrupt()),
      onEnd: end,
      onWarning: ({ message }) => view.note(message, "warn"),
    },
  );
  try {
    front.start();
    askForLine();
    void desk
      .open(textOf(given, "session"))
      .then(() => front.offer?.(desk.facts?.project?.ref.root ?? io.cwd))
      .catch((error: unknown) => end({ why: "broken", error }));
    const ending = await ended;
    isEnding = true;
    void asks?.stop();
    if (ending.why !== "gone") await front.drain?.();
    front.stop();
    return await close(invocation, desk, ending, isHurried);
  } finally {
    front.stop();
    over.abort();
    await asks?.stop();
    // What was written to a terminal that has gone fails only now.
    await new Promise((done) => setImmediate(done));
    release();
  }
}

const lineText = (own: OwnLine | null): string =>
  own === null ? "none" : `${oneLine(own.command, 200)} (${own.seconds} s)`;

const isFolder = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

type Opens = (
  invocation: Invocation,
  preferences: Preferences,
  own: TerminalSettings,
  view: View,
  end: (ending: End) => void,
  /** The interface is closed, and nothing is made ready for it any more. */
  over: AbortSignal,
) => Promise<Surface>;

const plainOf: Opens = async ({ io, given }, _preferences, _own, view, end) => {
  const { Plain } = await import("./plain.ts");
  const write = (text: string) => void io.stdout.write(text);
  const onLeave = () => end({ why: "left" });
  return new Plain({ stdin: io.stdin, write, view, isReader: given.reader, onLeave });
};

const screenOf: Opens = async ({ io, kernel }, preferences, own, view, end, over) => {
  const [{ Screen }, library, draws] = await Promise.all([
    import("./screen/screen.ts"),
    import("@earendil-works/pi-tui"),
    own.pictures ? askTerminal(io) : null,
  ]);
  const { ProcessTerminal, setCapabilityOverrides, setCellDimensions } = library;
  // The library goes by the names in the environment. Here the answer of the terminal counts.
  setCapabilityOverrides({ images: draws?.way === "kitty" ? "kitty" : null });
  if (draws !== null) {
    setCellDimensions(draws.cell);
    view.draws = drawsOn(draws, kernel, over);
  }
  return new Screen({
    terminal: new ProcessTerminal(),
    view,
    colors: colorsOf(io),
    preferences,
    own,
    onLeave: () => end({ why: "left" }),
    language: languageOf(io.env),
    suspend,
    edit: (draft, signal) => edited(draft, io.env, signal),
    onCrash: (error) => end({ why: "broken", error }),
  });
};

/** What makes the pictures is read only when there is one. */
function drawsOn(to: PictureTerminal, kernel: KernelDoor, over: AbortSignal): Draws {
  let made: Promise<Draws> | null = null;
  const gallery = () => {
    made ??= import("./picture/gallery.ts").then(({ Gallery }) => new Gallery(to, kernel, over));
    return made;
  };
  return {
    ofMessage: async (runId, handles) => (await gallery()).ofMessage(runId, handles),
    ofFiles: async (root, files) => (await gallery()).ofFiles(root, files),
  };
}

/** Stops the whole group, as the terminal does it for any other program. The shell's `fg` lets it go on. */
function suspend(again: () => void): void {
  process.kill(0, "SIGTSTP");
  // Time goes on while the program is stopped, so this comes at once when it goes on. It also comes where no shell can stop it.
  setTimeout(again, AWAKE_MS);
}

/** The name of the conversation when it is one that can be typed without quotes, else its ID. */
export function wayBack(name: string | undefined, sessionId: string): string {
  if (name === undefined || !/^[\p{L}\p{N}][\p{L}\p{N} .\-_]*$/u.test(name)) return sessionId;
  return name.includes(" ") ? `"${name}"` : name;
}

/** The terminal is the one of the shell again. What works here comes to its end, and the last lines say how to go on. */
async function close(
  { output, kernel }: Invocation,
  desk: Desk,
  ending: End,
  isHurried: Promise<false>,
): Promise<ExitCode> {
  const { task } = desk;
  const isCut = task !== null && task.how === "here";
  if (isCut) output.note("· the task is stopped, and its record is finished. Ctrl-C does not wait");
  const isOver = await Promise.race([desk.close(PATIENCE_MS), isHurried]);
  // Only now: it can have begun while the screen closed.
  const { sessionId } = desk;
  const run = task?.known?.runId;
  const id = run === undefined ? null : shortId({ run_id: run });
  if (!isOver) {
    // Its work here could keep the program. The timer itself does not.
    setTimeout(() => process.exit(EXIT.interrupted), LAST_MS).unref();
    process.once("exit", () => task?.dropCopies());
    output.note(
      id === null
        ? `! nobody knows whether it has begun. What has not ended: ${BRAND.command} history --open`
        : `! it was cut off. To go on with it: ${BRAND.command} resume ${id}`,
    );
  } else if (task !== null && id === null) output.note("· nothing was begun");
  else if (task !== null && !isCut)
    output.note(`· the run goes on without this screen: ${BRAND.command} watch ${id}`);
  const waits = desk.view.waiting.filter(({ kind }) => kind === "queue").length;
  if (waits > 0)
    output.note(
      waits === 1
        ? "· one message waits in this conversation, and nothing reads it before you go on with it"
        : `· ${waits} messages wait in this conversation, and nothing reads them before you go on with it`,
    );
  if (sessionId !== null) {
    const how = wayBack((await readNames(kernel.appHome)).get(sessionId), sessionId);
    output.note(`· to go on with this conversation: ${BRAND.command} tui --session ${how}`);
  }
  if (ending.why === "broken") throw ending.error;
  return isCut || ending.why !== "left" ? EXIT.interrupted : EXIT.success;
}
