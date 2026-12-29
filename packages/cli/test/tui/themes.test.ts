/** Themes of the interface (plan §14, H13, Appendix D): a file for each, the colors on the real screen, and what is said about a bad one. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { lookOf } from "../../src/show/look.ts";
import { DARK, faintIn, LIGHT, ratioOf, toneOf } from "../../src/show/palette.ts";
import { colorsIn, readTheme, themesOf } from "../../src/tui/theme-files.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";
import { type Given, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let shop: Workshop;
const open: Terminal[] = [];
const desks: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
beforeEach(() => {
  rmSync(join(shop.at.home, "config/themes"), { recursive: true, force: true });
  rmSync(join(shop.at.home, "config/terminal.json"), { force: true });
});
afterEach(async () => {
  for (const terminal of open.splice(0)) await terminal.close();
  for (const { desk, kernel } of desks.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const start = (given: Given = {}): Terminal => {
  const terminal = new Terminal(shop, given);
  open.push(terminal);
  return terminal;
};
const put = (path: string, value: string | object) => {
  mkdirSync(join(shop.at.home, "config/themes"), { recursive: true });
  const written = typeof value === "string" ? value : JSON.stringify(value);
  writeFileSync(join(shop.at.home, "config", path), written, { mode: 0o600 });
};
async function fresh(env: Record<string, string> = {}): Promise<Opened> {
  const one = new Opened(shop, { env });
  desks.push(one);
  await one.desk.open();
  return one;
}
const settings = () => JSON.parse(readFileSync(join(shop.at.home, "config/terminal.json"), "utf8"));

describe("a theme", () => {
  it("has the colors of the page, and each text of the built in ones can be read on its background", () => {
    const page = readFileSync("apps/web/src/theme/tokens.css", "utf8");
    const token = (theme: string, name: string) =>
      new RegExp(`data-theme="${theme}"\\][^}]*--${name}: (#[0-9a-f]{6});`, "u").exec(page)?.[1];
    for (const [theme, palette] of [
      ["dark", DARK],
      ["light", LIGHT],
    ] as const) {
      expect([theme, palette.amber.hex]).toEqual([theme, token(theme, "accent-amber")]);
      expect(palette.good.hex).toBe(token(theme, "status-pass"));
      expect(palette.bad.hex).toBe(token(theme, "status-fail"));
      expect(palette.background).toBe(token(theme, "bg-canvas"));
      expect(faintIn(palette)).toEqual([]);
    }
    expect(ratioOf("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(ratioOf("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    // Never as the number that would be enough.
    const almost = { ...LIGHT, background: "#ffffff", bad: toneOf("#777777") };
    expect(faintIn(almost)).toEqual([{ name: "bad", ratio: "4.4" }]);
  });

  it("is refused with its line when the file is wrong", () => {
    const wrong = (text: string) => {
      try {
        colorsIn(text, "config/themes/x.json");
      } catch (error) {
        return (error as Error).message;
      }
      return "taken";
    };
    expect(wrong('{\n  "amber": "#aabbcc",\n  "ambr": "#aabbcc"\n}')).toMatch(
      /^config\/themes\/x\.json, line 3: "ambr" is no color name.*amber, good, bad, warn, quiet, strong/u,
    );
    expect(wrong('{\n\n "good": "green" }')).toMatch(/line 3: "green" is no color.*#rrggbb/u);
    expect(wrong('{\n "good": "#aabbcc"\n "bad": "#aabbcc"\n}')).toMatch(/line 3: /u);
    expect(wrong('{ "good": "#aabbcc",\n"good": "#aabbcc" }')).toMatch(/line 2: "good" twice/u);
    expect(wrong('{ "good": "#aabbcc",\n')).toMatch(/line 2: /u);
    expect(wrong('{ "good": 3 }')).toMatch(/line 1: /u);
    expect(wrong("{}\nx")).toMatch(/line 2: /u);
    expect(wrong('{ "good": "\u001b[31m" }')).not.toContain("\u001b");
    // Behind a color stands nothing, also when the file writes it as JSON does.
    const more = wrong(String.raw`{ "good": "#aabbcc\u001b[2J" }`);
    expect(more).toMatch(/line 1: "#aabbcc.*is no color/u);
    expect(more).not.toContain("\u001b");
    expect(wrong('{ "background": "light", "quiet": "#AABBCC" }')).toBe("taken");
  });

  it("takes what it does not name from the built in one of its background, and says what is hard to read", async () => {
    put("themes/μου.json", { background: "light", amber: "#ffcc00" });
    const mine = await readTheme(shop.at.home, "μου");
    expect(mine?.amber.hex).toBe("#ffcc00");
    expect(mine?.good.hex).toBe(LIGHT.good.hex);
    expect(faintIn(mine as typeof DARK).map(({ name }) => name)).toEqual(["amber"]);
    expect(await readTheme(shop.at.home, "none")).toBeNull();
    await expect(readTheme(shop.at.home, "../terminal")).rejects.toThrow(/no name of a theme/u);
    await expect(readTheme(shop.at.home, "gone")).rejects.toThrow(/there is no theme "gone"/u);
    put("themes/dark.json", {});
    put("themes/zz.json", "{");
    const all = await themesOf(shop.at.home);
    expect(all.map(({ name }) => name)).toEqual(["dark", "light", "none", "dark", "zz", "μου"]);
    expect(all.filter(({ problem }) => problem !== null).map(({ name }) => name)).toEqual([
      "dark",
      "zz",
    ]);
  });

  it("changes nothing for the other commands until one is chosen, and then they have its colors", () => {
    const io = { env: { TERM: "xterm-256color" }, stdout: { isTTY: true, columns: 80 } } as never;
    expect(lookOf(io, false).good("x")).toBe("\u001b[32mx\u001b[39m");
    expect(lookOf(io, false, { palette: DARK }).good("x")).toBe("\u001b[32mx\u001b[39m");
    expect(lookOf(io, false, { palette: LIGHT }).good("x")).toContain("\u001b[38;5;");
    expect(lookOf(io, false, { palette: null }).good("x")).toBe("x");
  });
});

describe("/theme", () => {
  it("lists them, sets one at once and remembers it, and says which color is hard to read", async () => {
    put("themes/pale.json", { background: "#ffffff", quiet: "#aaaaaa" });
    put("themes/bad.json", '{\n "x": "#aaaaaa"\n}');
    const one = await fresh();
    await one.desk.submit("/theme");
    const list = one.of("page").at(-1)?.text ?? "";
    expect(list).toMatch(/dark \(now\)/u);
    expect(list).toContain("config/themes/bad.json, line 2");
    expect(list).toMatch(/pale.*quiet 2\.3:1/u);
    await one.desk.submit("/theme pale");
    expect(one.view.palette?.name).toBe("pale");
    expect(settings()).toEqual({ theme: "pale" });
    expect(one.lines.join("\n")).toMatch(/quiet has 2\.3:1.*4\.5:1/u);
    await one.desk.submit("/theme none");
    expect(one.view.palette).toBeNull();
    await one.desk.submit("/theme bad");
    expect(one.lines.join("\n")).toContain("line 2");
    expect(settings()).toEqual({ theme: "none" });
    expect(one.view.palette).toBeNull();
  });

  it("speaks Greek, and says when NO_COLOR stands before it", async () => {
    const one = await fresh({ LANG: "el_GR.UTF-8", NO_COLOR: "1" });
    await one.desk.submit("/theme light");
    expect(one.lines.join("\n")).toContain("το θέμα είναι light");
    expect(one.lines.join("\n")).toContain("NO_COLOR");
  });

  it("paints the whole real screen anew, also what stands there already", async () => {
    await shop.scene([says(text("Έγινε το **αρχείο** με `κώδικα`."))]);
    const at = start({ env: { COLORTERM: "truecolor" } });
    await at.sees("no run yet");
    at.type("Κάνε κάτι", KEY.enter);
    await at.sees("succeeded");
    const amber = (hex: string) =>
      [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(";");
    expect(at.screen.raw).toContain(`38;2;${amber(DARK.amber.hex)}m`);
    const before = at.screen.raw.length;
    at.type("/theme light", KEY.enter);
    await at.sees("the theme is light");
    at.save("theme-light");
    const after = at.screen.raw.slice(before);
    // The code in the answer was amber before, and is it again in the new one.
    expect(after).toContain(`38;2;${amber(LIGHT.amber.hex)}mκώδικα`);
    at.type("/theme", KEY.enter);
    await at.sees("light (now)");
    at.save("theme-list");
    const later = at.screen.raw.length;
    at.type("/theme none", KEY.enter);
    await at.sees("the theme is none");
    at.type("x");
    await at.sees("x");
    expect(at.screen.raw.slice(later).split("the theme is none")[1]).not.toMatch(/\[38;/u);
  });

  it("begins with the standard colors when the chosen file is bad, and says why", async () => {
    put("terminal.json", { theme: "bad" });
    put("themes/bad.json", "{\n\n");
    const at = start({ env: { COLORTERM: "truecolor" } });
    await at.sees("config/themes/bad.json, line 3");
    await at.sees("nothing works and nothing waits");
    expect(at.screen.raw).toContain("38;2;229;160;59m");
  });

  it("reads a theme anew with /reload", async () => {
    put("terminal.json", { theme: "own" });
    put("themes/own.json", { amber: "#ffcc00" });
    const at = start({ env: { COLORTERM: "truecolor" } });
    await at.sees("nothing works and nothing waits");
    expect(at.screen.raw).toContain("38;2;255;204;0m");
    put("themes/own.json", { amber: "#00ccff" });
    at.type("/reload", KEY.enter);
    await at.sees("amber #ffcc00 → amber #00ccff");
    expect(at.screen.raw).toContain("38;2;0;204;255m");
  });
});
