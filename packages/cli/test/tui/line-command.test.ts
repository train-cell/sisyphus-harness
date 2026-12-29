/**
 * `config/line.json`: a command of the person fills one line below the line for words (f-more-2 §3). The programs here are real ones of the
 * shell, and their clock is a real one, so each case waits for what it sees and never for a time.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { LINE_FILE, LineCommand, lineIn, readLineCommand } from "../../src/tui/line-command.ts";
import { Workshop } from "../support/workshop.ts";
import { until } from "./support/desk.ts";
import { Terminal } from "./support/pty.ts";
import { closeScreens, opened, settle, startClock } from "./support/screen.ts";
import { KEY } from "./support/virtual.ts";

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "line-")));
  mkdirSync(join(home, "config"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const put = (value: unknown) =>
  writeFileSync(join(home, LINE_FILE), typeof value === "string" ? value : JSON.stringify(value), {
    mode: 0o600,
  });

describe("config/line.json", () => {
  it("has a command, and how many seconds lie between two of its lines", async () => {
    expect(await readLineCommand(home)).toBeNull();
    put({ command: " date " });
    expect(await readLineCommand(home)).toEqual({ command: "date", seconds: 10 });
    put({ command: "date", seconds: 60 });
    expect(await readLineCommand(home)).toEqual({ command: "date", seconds: 60 });
  });

  it("is refused with its name when it has something else, and when others can change it", async () => {
    for (const wrong of [
      {},
      { command: "" },
      { command: 3 },
      { command: "a", seconds: 0 },
      { command: "a", seconds: 1.5 },
      { command: "a", seconds: 3_601 },
      { command: "a", more: 1 },
      "no json",
    ]) {
      put(wrong);
      await expect(readLineCommand(home), JSON.stringify(wrong)).rejects.toThrow(LINE_FILE);
    }
    put({ command: "date" });
    chmodSync(join(home, LINE_FILE), 0o666);
    await expect(readLineCommand(home)).rejects.toThrow("others can change it");
  });
});

describe("the words of the line", () => {
  it("are the first line with something in it, without its colors, and no sign moves the picture", () => {
    expect(lineIn("\n\u001b[32m main ✓\u001b[0m \nmore")).toBe("main ✓");
    expect(lineIn("a\u001b[2J\u001b]0;x\u0007\u202eb")).not.toMatch(/\p{C}/u);
    expect(lineIn(" \n")).toBeNull();
    expect([...(lineIn("x".repeat(5_000)) ?? "")].length).toBeLessThanOrEqual(400);
  });
});

describe("the command", () => {
  const open: LineCommand[] = [];
  afterEach(async () => {
    for (const one of open.splice(0)) await one.stop();
  });
  const begins = (
    command: string,
    more: { env?: Record<string, string>; patienceMs?: number; seconds?: number } = {},
  ) => {
    const lines: (string | null)[] = [];
    /** When each line came. Whoever waits for one can see it much later on a busy computer. */
    const times: number[] = [];
    const faults: string[] = [];
    const one = new LineCommand({
      ...{ command, seconds: more.seconds ?? 1, patienceMs: more.patienceMs ?? 10_000 },
      env: { PATH: process.env.PATH, HOME: home, ...more.env },
      facts: () => ({ project: "/a b/έργο", model: "local/qwen", turns: 3 }),
      onLine: (line) => {
        lines.push(line);
        times.push(performance.now());
      },
      onFault: (why) => faults.push(why),
    });
    open.push(one);
    one.start();
    return { one, lines, times, faults };
  };

  /** The program that has written its number into `pid` is not there any more. */
  const hasEnded = async () => {
    const pid = Number(readFileSync(join(home, "pid"), "utf8"));
    expect(pid).toBeGreaterThan(1);
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    });
  };

  it("reads what the task stands at from its input, and is asked again", async () => {
    const { lines } = begins(
      `cat > "$HOME/in.json"; echo x >> "$HOME/count"; wc -l < "$HOME/count"`,
    );
    await until(() => lines.length >= 2);
    expect(JSON.parse(readFileSync(join(home, "in.json"), "utf8"))).toEqual({
      project: "/a b/έργο",
      model: "local/qwen",
      turns: 3,
    });
    expect(lines.slice(0, 2).map((line) => line?.trim())).toEqual(["1", "2"]);
  });

  it("begins in the home of the person and never in the project, and hears of no key", async () => {
    const { lines } = begins(`echo "$(pwd) [$OPENAI_API_KEY] [$LANG]"`, {
      env: { OPENAI_API_KEY: "k", LANG: "el_GR.UTF-8" },
    });
    await until(() => lines.length > 0);
    expect(lines[0]).toBe(`${home} [] [el_GR.UTF-8]`);
  });

  it("begins in no project either when the shell has an empty name for the home", async () => {
    const { lines } = begins("pwd", { env: { HOME: "" } });
    await until(() => lines.length > 0);
    expect(lines[0]).not.toBe(process.cwd());
  });

  it("one that hangs is ended with everything that it has begun, and is told once", async () => {
    const { lines, faults } = begins(`(sleep 4; touch "$HOME/late") & sleep 60`, {
      patienceMs: 300,
    });
    await until(() => lines.length >= 2);
    expect(lines.slice(0, 2)).toEqual([null, null]);
    expect(faults).toEqual([expect.stringMatching(/line\.json.*0\.3 s/u)]);
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    expect(existsSync(join(home, "late"))).toBe(false);
  });

  it("one that fails or writes without an end gives no line, and what it has said is told once", async () => {
    const failed = begins("echo half; echo 'no such thing' >&2; exit 3");
    await until(() => failed.lines.length >= 2);
    expect(failed.lines.slice(0, 2)).toEqual([null, null]);
    expect(failed.faults).toEqual([expect.stringMatching(/exit 3.*no such thing/u)]);
    const endless = begins("yes", { patienceMs: 60_000 });
    await until(() => endless.lines.length > 0);
    expect(endless.lines[0]).toBe("y");
  });

  it("what it leaves in the background holds nobody up, and ends with it", async () => {
    // Nobody lets go of it, so whoever waits for it gets no line, only the word that it has hung.
    const { lines, faults } = begins(`sleep 600 & echo $! > "$HOME/pid"; echo quick`, {
      seconds: 60,
    });
    await until(() => lines.length > 0);
    expect([lines[0], faults]).toEqual(["quick", []]);
    await hasEnded();
  });

  it("the next one begins only after the seconds that the person has named", async () => {
    const { times } = begins("echo y", { seconds: 2 });
    await until(() => times.length >= 2);
    const [first = 0, second = 0] = times;
    expect(second - first).toBeGreaterThan(1_900);
  });

  it("after the end nothing begins, and what was at work has ended", async () => {
    const { one, lines } = begins(`echo $$ > "$HOME/pid"; echo x >> "$HOME/count"; sleep 600`);
    await until(() => existsSync(join(home, "count")));
    await one.stop();
    await hasEnded();
    // The next one would have begun after a second.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect([lines, readFileSync(join(home, "count"), "utf8")]).toEqual([[], "x\n"]);
  });
});

describe("the line on the screen", () => {
  beforeEach(startClock);
  afterEach(closeScreens);

  it("stands below everything, is cut to the width, and goes again", async () => {
    const at = await opened(40, 24);
    at.screen.ownLine("main ✓ 3 ahead");
    await settle();
    expect(at.terminal.screen.text.trimEnd().split("\n").at(-1)).toContain("main ✓ 3 ahead");
    at.screen.ownLine("ω".repeat(90));
    await settle();
    expect(
      [...(at.terminal.screen.text.trimEnd().split("\n").at(-1) ?? "").trim()].length,
    ).toBeLessThanOrEqual(40);
    // It says itself that there is more of it.
    expect(at.terminal.screen.text.trimEnd()).toMatch(/ω…$/u);
    at.screen.ownLine(null);
    await settle();
    expect(at.terminal.screen.text).not.toContain("ω");
  });
});

describe("the whole program", () => {
  let shop: Workshop;
  beforeEach(async () => {
    shop = await Workshop.open();
  });
  afterEach(async () => {
    await closeReplays();
    await shop.close();
  });

  it("shows the line of the person, says what is wrong with it once, and /reload reads the file again", async () => {
    const own = (command: string) =>
      writeFileSync(join(shop.at.home, LINE_FILE), JSON.stringify({ command, seconds: 1 }), {
        mode: 0o600,
      });
    await shop.scene([says(text("Έγινε."))]);
    own(`sed 's/.*"state":"\\([a-z]*\\)".*/state is \\1/'`);
    const terminal = new Terminal(shop);
    try {
      await terminal.sees("state is idle");
      terminal.type("Κάνε το", KEY.enter);
      await terminal.sees("Έγινε.");
      own("exit 4");
      terminal.type("/reload", KEY.enter);
      await terminal.sees("exit 4");
      await terminal.seesNot("state is idle");
      rmSync(join(shop.at.home, LINE_FILE));
      terminal.type("/reload", KEY.enter);
      await terminal.sees("→ none");
    } finally {
      await terminal.close();
    }
  });
});
