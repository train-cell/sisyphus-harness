/** What can stand in the place of a file when a rewind comes: another spelling of its name, a folder, a link, a repository of its own, a
 * file too long to keep, nothing at all (plan §7.6: a rewind never loses what is a person's). The real program, kernel, sandbox and git;
 * the replay server stands in for the model. */
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { MAX_KEPT_BYTES } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { atTerminal } from "./support/stand-ins.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

interface Told {
  readonly rewind: string;
  readonly restored: readonly string[];
  readonly removed: readonly string[];
  readonly kept: readonly { path: string; why: string }[];
  readonly unknown: readonly { path: string; why: string }[];
  readonly failed: readonly { path: string; why: string }[];
}

const at = (name: string) => shop.inProject(name);
const read = (name: string) => readFileSync(at(name), "utf8");

/** A run in which the model does this. The person says yes to every question. */
async function run(...turns: unknown[]): Promise<string> {
  await shop.modelSays([...turns, says(text("Έγινε."))]);
  const said = await shop.cli(["run", "Κάνε το", "-m", "accept-edits", "--json"], atTerminal());
  expect(said.exit, said.err).toBe(0);
  return (said.json() as { run_id: string }).run_id;
}

async function rewound(run_id: string, exit = 0): Promise<Told> {
  const said = await shop.cli(["rewind", run_id, "--yes", "--json"]);
  expect(said.exit, said.out + said.err).toBe(exit);
  return said.json() as Told;
}

const project = () => shop.scene([says(text("Ναι."))]);
/** The folder is no repository, so every file of it is walked. */
const withoutGit = () => rmSync(at(".git"), { recursive: true });
const named = (notes: readonly { path: string }[]) => notes.map(({ path }) => path);

describe("a rewind and the names of files", () => {
  it("does not take a file away because the harness has changed only the letters of its name", async () => {
    await project();
    withoutGit();
    const id = await run(bash("mv a.txt A.txt"));
    expect(readdirSync(shop.root)).toContain("A.txt");
    const told = await rewound(id);
    expect(read("A.txt")).toBe("ένα\n");
    // On a disk that tells the two names apart, the old one is back. On the others the person hears that the letters stay.
    if (readdirSync(shop.root).includes("A.txt")) {
      expect(told).toMatchObject({ restored: [], removed: [] });
      expect(named(told.kept)).toEqual(["a.txt"]);
      expect(told.kept[0]?.why).toContain("only the letters of its name: it is A.txt");
    } else expect(told.restored).toEqual(["a.txt"]);
  });

  it("brings the first state back when the name was changed and the content after it", async () => {
    await project();
    withoutGit();
    const id = await run(bash("mv a.txt A.txt", "c1"), bash("printf δύο > A.txt", "c2"));
    expect(await rewound(id)).toMatchObject({ restored: ["a.txt"], removed: [], failed: [] });
    expect(read("a.txt")).toBe("ένα\n");
  });

  it("knows a Greek name in both forms of Unicode as one file", async () => {
    await project();
    const name = "καφές ΐ.txt";
    writeFileSync(at(name.normalize("NFD")), "ένα");
    const digest = createHash("sha256").update("ένα").digest("hex").slice(0, 12);
    const path = name.normalize("NFC");
    const id = await run(
      calls(call("c1", "write"), args({ path, text: "δύο", digest })),
      bash(`printf τρία > '${path}'`, "c2"),
    );
    expect(read(path)).toBe("τρία");
    const told = await rewound(id);
    expect(told.kept).toEqual([]);
    expect(told.restored).toHaveLength(1);
    expect(read(path)).toBe("ένα");
  });
});

describe("a rewind and what stands in the place of a file", () => {
  it("brings the files of a folder back that the harness has replaced by a file", async () => {
    await project();
    mkdirSync(at("dir/deep"), { recursive: true });
    writeFileSync(at("dir/one"), "1");
    writeFileSync(at("dir/deep/two"), "2");
    const id = await run(bash("rm -r dir && printf file > dir"));
    const told = await rewound(id);
    expect(told.failed).toEqual([]);
    expect(read("dir/one") + read("dir/deep/two")).toBe("12");
  });

  it("brings a file back that the harness has replaced by a folder with files", async () => {
    await project();
    const id = await run(
      bash("rm a.txt", "c1"),
      bash("mkdir -p a.txt/b/c && printf x > a.txt/b/c/d && printf y > a.txt/e", "c2"),
    );
    const told = await rewound(id);
    expect(told.failed).toEqual([]);
    expect(read("a.txt")).toBe("ένα\n");
  });

  it("leaves a folder alone that a person has made there, with everything in it", async () => {
    await project();
    const id = await run(bash("rm a.txt"));
    mkdirSync(at("a.txt/άδειος"), { recursive: true });
    writeFileSync(at("a.txt/δικό μου"), "μου");
    const told = await rewound(id, 1);
    expect(named(told.failed)).toEqual(["a.txt"]);
    expect(told.failed[0]?.why).toContain("a folder with files");
    expect(readdirSync(at("a.txt")).sort()).toEqual(["άδειος", "δικό μου"].sort());
  });

  it("does not look through a link that a person has put in the place of a folder", async () => {
    await project();
    const outside = join(shop.at.home, "..", "έξω");
    mkdirSync(outside);
    mkdirSync(at("sub"));
    writeFileSync(at("sub/f"), "πριν");
    const id = await run(bash("printf changed > sub/f"));
    renameSync(at("sub"), at("sub-παλιό"));
    // The file behind the link is the very one that the harness would know.
    writeFileSync(join(outside, "f"), "changed");
    symlinkSync(outside, at("sub"));
    const told = await rewound(id);
    expect(told).toMatchObject({ restored: [], removed: [], failed: [] });
    expect(named(told.kept)).toEqual(["sub/f"]);
    expect(readFileSync(join(outside, "f"), "utf8")).toBe("changed");
    expect(lstatSync(at("sub")).isSymbolicLink()).toBe(true);
  });

  it("does not take a file away that is too long to come back, and says so", async () => {
    await project();
    const more = MAX_KEPT_BYTES + 1;
    const id = await run(bash(`head -c ${more} /dev/zero > made.bin && printf x > small.txt`));
    const told = await rewound(id);
    expect(told.removed).toEqual(["small.txt"]);
    expect(named(told.unknown)).toEqual(["made.bin"]);
    expect(statSync(at("made.bin")).size).toBe(more);
  });

  it("says that a file which a person has taken away does not come back", async () => {
    await project();
    const id = await run(bash("printf δύο > a.txt"));
    rmSync(at("a.txt"));
    const told = await rewound(id);
    expect(existsSync(at("a.txt"))).toBe(false);
    expect(told.kept).toEqual([
      { path: "a.txt", why: expect.stringContaining("taken away") as string },
    ]);
  });

  it("makes no new folder where the project was", async () => {
    await project();
    const id = await run(bash("rm a.txt"));
    renameSync(shop.root, `${shop.root}-αλλού`);
    const said = await shop.cli(["rewind", id, "--yes"], { cwd: shop.at.home });
    expect(said.exit, said.out).toBe(2);
    expect(said.err).toContain("is not there");
    expect(existsSync(shop.root)).toBe(false);
  });
});

describe("a rewind and what nobody has seen", () => {
  it("covers the files of a repository inside of the project", async () => {
    await project();
    const lib = at("vendor/βιβλιοθήκη");
    mkdirSync(lib, { recursive: true });
    shop.git("-C", lib, "init", "--quiet");
    writeFileSync(join(lib, "l.txt"), "lib");
    writeFileSync(join(lib, ".gitignore"), "out\n");
    shop.git("-C", lib, "add", ".");
    shop.git("-C", lib, "commit", "--quiet", "-m", "lib");
    // As `git submodule add` leaves it: the index of the project has the commit of the other repository.
    shop.git("-c", "advice.addEmbeddedRepo=false", "add", "vendor");
    shop.git("commit", "--quiet", "-m", "with a library");
    mkdirSync(at("nested"));
    shop.git("-C", at("nested"), "init", "--quiet");
    writeFileSync(at("nested/n.txt"), "nested");
    const id = await run(
      bash("printf X > vendor/βιβλιοθήκη/l.txt; printf X > nested/n.txt; printf X > nested/new"),
    );
    expect(read("nested/n.txt")).toBe("X");
    const told = await rewound(id);
    expect(told.failed).toEqual([]);
    expect(readFileSync(join(lib, "l.txt"), "utf8") + read("nested/n.txt")).toBe("libnested");
    expect(existsSync(at("nested/new"))).toBe(false);
  });

  it("says that nobody knows what a job in the background has changed", async () => {
    await project();
    const job = calls(
      call("c1", "bash"),
      args({ command: "printf JOB > a.txt; touch done", background: true }),
    );
    const id = await run(job, bash("while [ ! -e done ]; do sleep 0.1; done", "c2"));
    expect(read("a.txt")).toBe("JOB");
    const said = await shop.cli(["rewind", id, "--yes", "--json"]);
    const told = said.json() as Told;
    expect(told.unknown.map(({ why }) => why).join("\n")).toContain("a job in the background");
  });
});

describe("the question before a rewind", () => {
  it("names each file, what becomes of it and what stays, without the signs of a terminal", async () => {
    await project();
    const id = await run(
      writes("νέο.txt", "νέο\n", "c1"),
      bash("printf δύο > a.txt; printf x > $'κακό\\033[31m.txt'; printf 3 > AGENTS.md", "c2"),
    );
    writeFileSync(at("AGENTS.md"), "ο άνθρωπος\n");
    const asked = await shop.cli(["rewind", id], {
      ...{ isTerminal: true, columns: 60 },
      replies: [["Bring these files back?", "όχι"]],
    });
    expect(asked.exit).toBe(3);
    const lines = asked.err.split("\n").map((line) => line.trim());
    expect(lines).toContain("back  a.txt");
    expect(lines).toContain("away  νέο.txt");
    expect(asked.err).toContain("AGENTS.md");
    expect(asked.err).not.toContain("\u001b[31m.txt");
    expect(read("a.txt")).toBe("δύο");
    // Where nobody can be asked, the same lines say what `--yes` would do.
    const alone = await shop.cli(["rewind", id]);
    expect(alone.exit).toBe(3);
    expect(alone.err).toContain("back  a.txt");
  });

  it("is about the conversation that a person names as the list of them does", async () => {
    await project();
    const id = await run(bash("printf δύο > a.txt"));
    const { session_id } = await shop.at.system.call("run.get", { run_id: id });
    const listed = (await shop.cli(["sessions"])).out.split(/\s/)[0] ?? "";
    expect(session_id.startsWith(listed)).toBe(true);
    expect((await rewound(listed)).restored).toEqual(["a.txt"]);
  });
});
