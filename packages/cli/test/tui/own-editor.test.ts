/**
 * Ctrl-G: the person's own editor, a real program in a real terminal. It has the keyboard and the screen for itself, its file is only for
 * them, and the work here goes on beside it. Ctrl-R: what the record knows of the words that were typed before.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Earlier } from "../../src/tui/earlier.ts";
import { edited, editorOf } from "../../src/tui/own-editor.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";
import { pause, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

// Whole programs start here, and a busy computer takes its time.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
const never = new AbortController().signal;
let shop: Workshop;
const open: Terminal[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const terminal of open.splice(0)) await terminal.close();
  await closeReplays();
});
afterAll(() => shop.close());

let count = 0;
/** A program of the shell with the file of the words as `$1`. */
function editor(script: string): string {
  count += 1;
  const place = join(shop.at.home, `editor-${count}`);
  writeFileSync(place, `#!/bin/sh\n${script}\n`);
  chmodSync(place, 0o755);
  return place;
}
const notes = () => join(shop.at.home, `notes-${count}`);
function start(program: string): Terminal {
  const terminal = new Terminal(shop, { env: { EDITOR: program } });
  open.push(terminal);
  return terminal;
}

describe("the person's own editor", () => {
  it("gets the terminal, the keyboard and a file that only they can read, and its words are in the line afterwards", async () => {
    const server = await shop.scene([says(text("Έγινε."))]);
    const program = editor(`echo THE EDITOR
ls -ld "$(dirname "$1")" "$1" > "${join(shop.at.home, `notes-${count + 1}`)}"
echo "$1" >> "${join(shop.at.home, `notes-${count + 1}`)}"
cat "$1"
read answer
printf '%s\\r\\nκαι %s\\n\\n' "$(cat "$1")" "$answer" > "$1"`);
    const terminal = start(program);
    await terminal.sees("Enter sends");
    terminal.type("Γράψε");
    await terminal.sees("Γράψε");
    terminal.type("\u0007");
    await terminal.sees("THE EDITOR");
    expect(terminal.screen.isAlternate).toBe(false);
    terminal.type("μια γραμμή ακόμη\r");
    await terminal.sees("και μια γραμμή ακόμη");
    expect(terminal.screen.isAlternate).toBe(true);
    const [folder = "", file = "", place = ""] = readFileSync(notes(), "utf8").trim().split("\n");
    expect([folder.slice(0, 10), file.slice(0, 10)]).toEqual(["drwx------", "-rw-------"]);
    expect([existsSync(place), existsSync(dirname(place))]).toEqual([false, false]);
    expect(server.player.requests).toHaveLength(0);
    terminal.type(KEY.enter);
    await terminal.sees("Έγινε.");
    const said = server.player.requests[0]?.request.messages.map((one) => one.text).join("\n");
    expect(said).toContain("Γράψε\nκαι μια γραμμή ακόμη");
    terminal.type("\u0004");
    expect((await terminal.ended).isSame).toBe(true);
  });

  it("has Ctrl-C and Ctrl-Z for itself, while a task here goes on and its question waits", async () => {
    await shop.scene([bash("sleep 1; touch x"), says(text("Έγινε."))]);
    const program = editor(`trap 'echo CAUGHT' INT
echo THE EDITOR
kill -TSTP 0
read answer
read again
echo "words $again" > "$1"`);
    const terminal = start(program);
    await terminal.sees("Enter sends");
    terminal.type("Φτιάξε το x", KEY.enter);
    await terminal.sees("Φτιάξε το x");
    terminal.type("\u0007");
    await terminal.sees("THE EDITOR");
    terminal.type("\u0003");
    await terminal.sees("CAUGHT");
    await pause(1_500);
    expect(terminal.text).not.toContain("May this happen once?");
    terminal.type("\r", "\r");
    await terminal.sees("words");
    await terminal.sees("May this happen once?");
    expect(existsSync(shop.inProject("x"))).toBe(false);
  });

  it("is ended with the program, and leaves no file", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const program = editor(`echo "$1" > "${join(shop.at.home, `notes-${count + 1}`)}"
echo THE EDITOR
exec sleep 60`);
    const terminal = start(program);
    await terminal.sees("Enter sends");
    terminal.type("\u0007");
    await terminal.sees("THE EDITOR");
    const begun = Date.now();
    terminal.signal("SIGTERM");
    expect((await terminal.ended).isSame).toBe(true);
    expect(Date.now() - begun).toBeLessThan(30_000);
    const file = readFileSync(notes(), "utf8").trim();
    await expect.poll(() => existsSync(dirname(file))).toBe(false);
  });

  it("is the program that the person has named, with its options, and never one that we choose", async () => {
    expect(editorOf({ VISUAL: "code --wait", EDITOR: "vi" })).toBe("code --wait");
    expect(editorOf({ VISUAL: " ", EDITOR: "nano -w" })).toBe("nano -w");
    expect(editorOf({})).toBeNull();
    expect(await edited("x", {}, never)).toEqual({ why: expect.stringContaining("EDITOR=nano") });
    const program = editor('shift; echo "$#" > "$1"');
    const env = { PATH: process.env.PATH, EDITOR: `${program} --wait` };
    expect(await edited("x", env, never)).toEqual({ text: "1" });
  });

  it("goes on at once when the terminal stops it, and nobody listens for that afterwards", async () => {
    const heard = join(shop.at.home, "heard");
    const program = editor(`trap 'echo on > "${heard}"' CONT
echo begun > "${heard}"
while [ "$(cat "${heard}")" = begun ]; do sleep 0.05; done
echo done > "$1"`);
    const before = process.listenerCount("SIGTSTP");
    const words = edited("x", { PATH: process.env.PATH, EDITOR: program }, never);
    await expect.poll(() => existsSync(heard) && readFileSync(heard, "utf8")).toBe("begun\n");
    expect(process.listenerCount("SIGTSTP")).toBe(before + 1);
    // Nobody hears it but the listeners.
    process.emit("SIGTSTP", "SIGTSTP");
    expect(await words).toEqual({ text: "done" });
    expect(process.listenerCount("SIGTSTP")).toBe(before);
  });

  it("may end its lines as on Windows", async () => {
    const program = editor("printf 'α\\r\\nβ\\r\\n' > \"$1\"");
    const env = { PATH: process.env.PATH, EDITOR: program };
    expect(await edited("x", env, never)).toEqual({ text: "α\nβ" });
  });

  it("changes no word when it ends badly, is not there, or writes far too much", async () => {
    const with_ = (program: string) =>
      edited("x", { PATH: process.env.PATH, EDITOR: program }, never);
    expect(await with_(editor("echo y > $1; exit 3"))).toEqual({
      why: "the editor has ended with exit 3, and your words are as they were",
    });
    expect(await with_("/nowhere/at-all")).toEqual({ why: expect.stringContaining("exit 127") });
    expect(await with_(editor('head -c 1100000 /dev/zero > "$1"'))).toEqual({
      why: expect.stringContaining("longer than 1 MiB"),
    });
    expect(await with_(editor('rm "$1"'))).toEqual({
      why: expect.stringContaining("did not work"),
    });
  });
});

describe("what was typed before", () => {
  it("is found with each form of a letter, once, and never as the line that stands there", async () => {
    const typed = ["Ο ΛΟΓΟΣ", "ο λόγος", "ο λόγος", "κάτι άλλο", "λόγος"];
    const earlier = new Earlier(async () => typed);
    expect(await earlier.next("λογοσ")).toMatchObject({ text: "Ο ΛΟΓΟΣ" });
    expect(await earlier.next("Ο ΛΟΓΟΣ")).toMatchObject({
      ...{ text: "ο λόγος", say: expect.stringContaining("2 of 3") },
    });
    const same = new Earlier(async () => typed);
    expect((await same.next("λόγος")).say).toContain("1 of 2");
    expect(await new Earlier(async () => []).next("")).toMatchObject({
      ...{ text: null, say: "nothing that you have typed here" },
    });
  });

  it("does not come back to the screen with a credential in it", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const key = ["sk", "ant", "api03", "A1b2C3d4".repeat(6)].join("-");
    const one = new Opened(shop);
    try {
      await one.desk.open();
      await one.desk.submit(`Γιατί δεν ισχύει το ${key};`);
      await one.desk.submit("Και τώρα;");
      expect(await one.desk.typed()).toEqual(["Και τώρα;"]);
    } finally {
      await one.desk.close(5_000);
      await one.kernel.close();
    }
  });

  it("comes out of the record of this project: the words of the person, newest first, and of nobody else", async () => {
    await shop.scene([
      ...[says(text("Ένα.")), writes("b.txt", "β\n"), says(text("Δύο."))],
      says(text("Για το ρολόι.")),
    ]);
    const one = new Opened(shop);
    try {
      await one.desk.open();
      expect(await one.desk.typed()).toEqual([]);
      await one.desk.submit("Πρώτο;");
      await one.desk.submit("/mode accept-edits");
      await one.desk.submit("Δεύτερο;");
      // Taking files back is a run too, and the clock begins runs of its own. Nobody has typed their words.
      await one.desk.submit("/rewind --yes");
      vi.stubEnv("HARNESS_ORIGIN", "cron_run");
      const other = await shop.cli(["run", "--mode", "plan", "Του ρολογιού"]);
      vi.unstubAllEnvs();
      expect(other.exit, other.err).toBe(0);
      expect(await one.desk.typed()).toEqual(["Δεύτερο;", "Πρώτο;"]);
    } finally {
      await one.desk.close(5_000);
      await one.kernel.close();
    }
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const other = new Opened(shop);
    try {
      await other.desk.open();
      expect(await other.desk.typed()).toEqual([]);
    } finally {
      await other.desk.close(5_000);
      await other.kernel.close();
    }
  });
});
