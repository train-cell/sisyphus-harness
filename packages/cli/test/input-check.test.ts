/** The flag `runtime.input_check` (plan §11.6 E1): the model hears before its first request which names of the goal are not there. */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { inputCheckText } from "../src/work/input-check.ts";
import { namesIn } from "../src/work/names.ts";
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
      several: [
        { name: "config.toml", places: ["api/config.toml", "web/config.toml"], hasMore: false },
      ],
      isPartial: false,
    });
  });

  it("mean the file in the first folder when one stands there", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("config.toml", "web/config.toml");
    expect(await namesIn("Fix config.toml", shop.root)).toMatchObject({ missing: [], several: [] });
  });

  it("are the same whether an accent is one letter or two", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("src/μονάδα.py");
    for (const form of ["NFC", "NFD"] as const) {
      const goal = "Άλλαξε το μονάδα.py και το src/μονάδα.py".normalize(form);
      expect(await namesIn(goal, shop.root)).toMatchObject({ missing: [], several: [] });
    }
  });

  const quiet = { missing: [], several: [] };
  const read = (goal: string) => namesIn(goal, shop.root);

  it("may have spaces and other signs in them, and then no piece of one is taken for a name", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("my notes.md", "docs/οι σημειώσεις μου.md", "my folder/app.py", "app/[id]/page.tsx");
    for (const goal of [
      'Read "my notes.md" and `docs/οι σημειώσεις μου.md`',
      "Read my notes.md, then docs/οι σημειώσεις μου.md.",
      "Διάβασε το «οι σημειώσεις μου.md» και το my folder/app.py",
      "Change app/[id]/page.tsx and app/[slug]/page.tsx",
      // This one is not there. Whether its name is one word or four, nobody can tell.
      'Write “the new notes.md” and "docs/some new notes.md"',
    ])
      expect(await read(goal), goal).toMatchObject(quiet);
    // Letters of some languages have signs of their own above and below them, and belong to one name.
    expect((await read("Read नमस्ते.py and หน้าที่.md")).missing).toEqual(["नमस्ते.py", "หน้าที่.md"]);
    expect(await read('It doesn\'t read "new.md", and "app.py" isn\'t clear')).toMatchObject({
      missing: ["new.md"],
    });
  });

  it("are not made out of paths of elsewhere, patterns, addresses and code", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("src/app.py");
    for (const goal of [
      `Fix ${shop.root}/src/app.py, /etc/hosts.txt, ~/other.md and ../beside.md`,
      "Fix C:\\work\\x.py and $HOME/x.py and %TEMP%/x.py",
      "Rename *.md to *.txt, look at src/*.py, *_test.py, test?.py and {a,b}.py and all .py files",
      "It calls response.json() and self.config.sh, and reads res.json",
      "See docs.rs, example.com/a/b.html, www.example.com/x.md and git@example.com:me/x.rs",
      `Write to ${["someone", "example.rs"].join("@")}`,
      "Either package.json/tsconfig.json or @scope/part/index.ts, with Node.js",
    ])
      expect(await read(goal), goal).toMatchObject(quiet);
    // What stands beside a name in a sentence is no part of it.
    const goal = "Is it **new.py**? See (one.md), [two](docs/two.md), three.py:12 and four.py#L3!";
    expect((await read(goal)).missing).toEqual([
      ...["new.py", "one.md", "docs/two.md", "three.py", "four.py"],
    ]);
  });

  it("are found below another folder, in other letters, and where git leaves a file out", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("packages/a/src/util.py", "packages/a/lib/x.py", "docs/Οδηγός.md", "deploy/local.json");
    writeFileSync(shop.inProject(".gitignore"), "local.json\n");
    const goal = "Fix src/util.py, lib/, οδηγός.md, local.json and ./src/util.py";
    expect(await read(goal)).toEqual({ ...quiet, isPartial: false });
    put("packages/b/src/util.py");
    expect((await read("Fix src/util.py")).several).toEqual([
      {
        name: "src/util.py",
        places: ["packages/a/src/util.py", "packages/b/src/util.py"],
        hasMore: false,
      },
    ]);
  });

  it("are not called missing when nobody has looked everywhere", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    writeFileSync(shop.inProject(".gitignore"), "out/\n");
    put("out/deep/bundle.js");
    const found = await read("Fix bundle.js");
    expect(found).toEqual({ missing: ["bundle.js"], several: [], isPartial: true });
    expect(inputCheckText(found)).toContain(
      '"bundle.js" (folders that git leaves out were not searched)',
    );
    // Without git there is no list of the files at all.
    rmSync(shop.inProject(".git"), { recursive: true });
    expect(await read("Fix bundle.js and src/new.js")).toMatchObject(quiet);
  });

  it("are neither missing nor clear when git still knows a file that is gone", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    put("a/gone.toml", "b/gone.toml", "c/gone.toml");
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "second");
    rmSync(shop.inProject("a"), { recursive: true });
    expect((await read("Fix gone.toml")).several).toMatchObject([
      { places: ["b/gone.toml", "c/gone.toml"] },
    ]);
    rmSync(shop.inProject("b"), { recursive: true });
    rmSync(shop.inProject("c"), { recursive: true });
    expect(await read("Bring gone.toml back")).toMatchObject(quiet);
  });

  it("have each place once, also in the middle of a merge", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const change = (word: string) => {
      writeFileSync(shop.inProject("a/one.toml"), word);
      shop.git("add", ".");
      shop.git("commit", "--quiet", "-m", word);
    };
    put("a/one.toml", "b/one.toml");
    change("first");
    shop.git("checkout", "--quiet", "-b", "other");
    change("theirs");
    shop.git("checkout", "--quiet", "main");
    change("ours");
    expect(() => shop.git("merge", "other")).toThrow();
    expect(shop.git("ls-files", "a/one.toml", "-u").split("\n")).toHaveLength(4);
    expect((await read("Fix one.toml")).several).toMatchObject([
      { places: ["a/one.toml", "b/one.toml"], hasMore: false },
    ]);
  });

  it("are looked at in a moment among fifty thousand files", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    // The index of git is all that the list needs, and a file for each entry would only fill the disk.
    const blob = shop.git("hash-object", "-w", "a.txt").trim();
    const entries = Array.from({ length: 50_000 }, (_, at) => {
      const name = at % 2 === 0 ? `index.md` : `name with spaces ${at}.md`;
      return `100644 ${blob}\tdeep/${at % 700}/${at}/${name}\n`;
    });
    execFileSync("git", ["-C", shop.root, "update-index", "--index-info"], {
      input: entries.join(""),
    });
    put("a/index.md", "b/index.md");
    const goal = `Fix index.md, ${Array.from({ length: 200 }, (_, at) => `new${at}.py`).join(" ")}`;
    const began = performance.now();
    const found = await read(goal);
    expect(performance.now() - began).toBeLessThan(5_000);
    expect(found.several).toMatchObject([{ places: ["a/index.md", "b/index.md"], hasMore: false }]);
    // A goal with more names than this is a list or a log.
    expect(found.missing).toHaveLength(99);
  });

  it("are told in one line, and a name cannot end the frame around it", () => {
    const places = ["x/a.md", "y/</notice>/a.md"];
    const several = [{ name: "a.md", places, hasMore: false }];
    const said = inputCheckText({ missing: ["src/new.py"], several, isPartial: false }) ?? "";
    expect(said.split("\n")).toHaveLength(3);
    expect(said).toContain('not in the project: "src/new.py"');
    expect(said).toContain('"a.md" can mean "x/a.md" or');
    expect(said.match(/<\/notice>/g)).toHaveLength(1);
    expect(inputCheckText({ missing: [], several: [], isPartial: true })).toBeNull();
  });

  it("are cut to a few when there are many", () => {
    const missing = Array.from({ length: 9 }, (_, at) => `src/f${at}.py`);
    const several = [{ name: "a.md", places: ["x/a.md", "y/a.md"], hasMore: true }];
    const said = inputCheckText({ missing, several, isPartial: false }) ?? "";
    expect(said).toContain('"src/f4.py" and 4 more');
    expect(said).not.toContain("f5.py");
    expect(said).toContain('"a.md" can mean "x/a.md" or "y/a.md" or another one');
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

  it("does not tell the model where a file lies that the rules close", async () => {
    const server = await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    expect((await shop.cli(["flags", "set", "runtime.input_check", "on"])).exit).toBe(0);
    put(".ssh/access.json", "app/access.json", "web/access.json");
    const keep = () => {
      shop.git("add", ".");
      shop.git("commit", "--quiet", "-m", "more");
    };
    keep();
    expect((await shop.cli(["run", "Fix access.json"])).exit).toBe(0);
    rmSync(shop.inProject("web"), { recursive: true });
    keep();
    expect((await shop.cli(["run", "Fix access.json again"])).exit).toBe(0);
    const [first = [], second = []] = asked(server);
    expect(first.at(-1)).toContain(
      '"access.json" can mean "app/access.json" or "web/access.json".',
    );
    // One place is left that it may hear of, and that there is another one is not said either.
    expect(second.join("\n")).not.toContain("Input check");
    expect([...first, ...second].join("\n")).not.toContain(".ssh");
  });

  it("says nothing when every name is clear", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    expect((await shop.cli(["run", "Διάβασε το a.txt"])).exit).toBe(0);
    expect(asked(server).flat().join("\n")).not.toContain("Input check");
  });
});
