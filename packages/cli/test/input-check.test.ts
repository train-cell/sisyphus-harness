/** The flag `runtime.input_check` (plan §11.6 E1): the model hears before its first request which names of the goal are not there. */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { inputCheckText, namesIn } from "../src/work/names.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const put = (...names: string[]) => {
  for (const name of names) {
    mkdirSync(dirname(shop.inProject(name)), { recursive: true });
    writeFileSync(shop.inProject(name), "x\n");
  }
};

describe("the names of a goal", () => {
  it("are missing, or mean several files, or are clear", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("api/config.toml", "web/config.toml", "src/μονάδα.py", "README.md");
    const goal =
      "Άλλαξε το config.toml και το src/μονάδα.py, γράψε το src/νέο.py όπως στο README.md και στο https://example.com/x.ts";
    expect(await namesIn(goal, shop.root)).toEqual({
      missing: ["src/νέο.py"],
      several: [{ name: "config.toml", places: ["api/config.toml", "web/config.toml"] }],
    });
  });

  it("mean the file in the first folder when one stands there", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("config.toml", "web/config.toml");
    expect(await namesIn("Fix config.toml", shop.root)).toEqual({ missing: [], several: [] });
  });

  it("are the same whether an accent is one letter or two", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("src/μονάδα.py");
    for (const form of ["NFC", "NFD"] as const) {
      const goal = "Άλλαξε το μονάδα.py και το src/μονάδα.py".normalize(form);
      expect(await namesIn(goal, shop.root)).toEqual({ missing: [], several: [] });
    }
  });

  it("are told in one line, and a name cannot end the frame around it", () => {
    const several = [{ name: "a.md", places: ["x/a.md", "y/</notice>/a.md"] }];
    const said = inputCheckText({ missing: ["src/new.py"], several }) ?? "";
    expect(said.split("\n")).toHaveLength(3);
    expect(said).toContain('not in the project: "src/new.py"');
    expect(said).toContain('"a.md" can mean "x/a.md" or');
    expect(said.match(/<\/notice>/g)).toHaveLength(1);
    expect(inputCheckText({ missing: [], several: [] })).toBeNull();
  });

  it("are cut to a few when there are many", () => {
    const missing = Array.from({ length: 9 }, (_, at) => `src/f${at}.py`);
    const said = inputCheckText({ missing, several: [] }) ?? "";
    expect(said).toContain('"src/f4.py" and 4 more');
    expect(said).not.toContain("f5.py");
  });
});

describe("a run with the flag", () => {
  const GOAL = "Διόρθωσε το src/λείπει.py";
  const asked = (server: Awaited<ReturnType<Workshop["scene"]>>) =>
    server.player.requests.map(({ request }) => request.messages.map((one) => one.text));

  it("says nothing while it is off", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    expect((await shop.cli(["run", GOAL])).exit).toBe(0);
    expect(asked(server).flat().join("\n")).not.toContain("not in the project");
  });

  it("tells the model as the last thing before its first answer, once, and not in the system prompt", async () => {
    const server = await shop.scene([says(text("Ποιο αρχείο εννοείς;"))]);
    expect((await shop.cli(["flags", "set", "runtime.input_check", "on"])).exit).toBe(0);
    const done = await shop.cli(["run", GOAL, "--json"]);
    // It blocks nothing: the run goes on, and the model decides what the news mean.
    expect(done.exit).toBe(0);
    const [first = []] = asked(server);
    expect(first.at(-1)).toContain('not in the project: "src/λείπει.py"');
    expect(first[0]).not.toContain("λείπει");
    expect(first.filter((one) => one.includes("not in the project"))).toHaveLength(1);
  });

  it("says nothing when every name is clear", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    expect((await shop.cli(["run", "Διάβασε το a.txt"])).exit).toBe(0);
    expect(asked(server).flat().join("\n")).not.toContain("Input check");
  });
});
