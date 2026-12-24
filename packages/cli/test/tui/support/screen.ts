/** The screen on a terminal in memory, with a desk that only writes down what the keys ask for. Its clock is the one of the test. */
import { vi } from "vitest";
import type { Row } from "../../../src/art/card.ts";
import type { SeenDesk } from "../../../src/tui/desk.ts";
import type { Shown } from "../../../src/tui/question.ts";
import { Screen } from "../../../src/tui/screen/screen.ts";
import type { Colors } from "../../../src/tui/theme.ts";
import { View } from "../../../src/tui/view.ts";
import { columnsOf } from "./emulator.ts";
import { facts } from "./facts.ts";
import { VirtualTerminal } from "./virtual.ts";

export const START = Date.parse("2026-01-01T12:10:09.000Z");
export const CAPS = {
  max_tokens: 1_000_000,
  max_turns: 60,
  max_wall_ms: 2_700_000,
  max_cost_usd: 1,
};
export const HERE = { how: "here", isStopping: false, known: null } as const;
const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const width = (line: string) =>
  [...letters.segment(line)].reduce((sum, { segment }) => sum + columnsOf(segment), 0);

type FakeDesk = Omit<SeenDesk, "task"> & { task: SeenDesk["task"] };

/** Records what the keys ask for. The real desk has its own tests. */
export function fakeDesk(said: string[]) {
  const desk = {
    facts: facts(),
    task: null as SeenDesk["task"],
    caps: CAPS,
    place: {
      project: "έργο",
      branch: "main",
      mode: "ask",
      model: "local/qwen",
      isLocal: true,
      isBackground: false,
    },
    stops: ["stops", "leave"],
    submit: async (text: string) => void said.push(`submit ${text}`),
    queue: async (text: string) => void said.push(`queue ${text}`),
    stop: () => {
      if (desk.task === null) return "nothing";
      const next = desk.stops.shift() ?? "leave";
      said.push(`stop: ${next}`);
      return next;
    },
    completions: async () => [
      { name: "review", takes: "[RUN]", summary: "what a run may do" },
      { name: "models find", takes: "[URL]", summary: "look for models" },
      { name: "models", takes: "", summary: "the models" },
      { name: "mode", takes: "[ask | plan]", summary: "what may be done" },
      { name: "έκδοση", takes: "", summary: "a text of the project" },
    ],
  };
  return desk as unknown as FakeDesk;
}

export interface Opened {
  readonly terminal: VirtualTerminal;
  readonly screen: Screen;
  readonly view: View;
  readonly desk: FakeDesk;
  readonly said: string[];
  /** The shell gives the terminal back. */
  wakes(): void;
}
const open: Screen[] = [];

export async function opened(
  columns = 80,
  rows = 24,
  given: { colors?: Colors; hasArt?: boolean; isStill?: boolean } = {},
  root = "/Users/example/project",
): Promise<Opened> {
  const { colors = "none", hasArt = false, isStill = true } = given;
  const terminal = new VirtualTerminal(columns, rows);
  const said: string[] = [];
  const view = new View();
  const desk = fakeDesk(said);
  let again: () => void = () => undefined;
  const screen = new Screen({
    terminal,
    view,
    colors,
    preferences: { hasArt, isStill, mouse: false },
    onLeave: () => said.push("leave"),
    suspend: (then) => {
      said.push("suspend");
      again = then;
    },
    onCrash: (error) => said.push(`crash ${(error as Error).message}`),
  });
  open.push(screen);
  screen.attach(desk);
  screen.start();
  await screen.offer(root);
  await settle(100);
  return { terminal, screen, view, desk, said, wakes: () => again() };
}
export const settle = (ms = 100) => vi.advanceTimersByTimeAsync(ms);

// stands in: a question that the kernel asks. `desk.test.ts` and `terminal.test.ts` have real ones.
export const shown = (rows: Row[], more: Partial<Shown> = {}): Shown => ({
  runId: "run-1",
  rows: (_now, isClose) => (isClose ? [...rows, { name: "digest", text: "abc123" }] : rows),
  change: null,
  text: null,
  ...more,
});
export const COMMAND = [{ name: "command", text: "rm -rf δοκιμή" }];
export const never = new AbortController().signal;

/** Asks, and collects what comes back. */
export const ask = (at: Opened, question = shown(COMMAND), signal = never) => {
  const answers: (boolean | null)[] = [];
  void at.screen.ask(question, signal).then((yes) => answers.push(yes));
  return answers;
};

/** Before each test: a clock that only the test moves. */
export const startClock = () => vi.useFakeTimers({ now: START });
/** After each test. */
export function closeScreens(): void {
  for (const screen of open.splice(0)) screen.stop();
  vi.useRealTimers();
}
