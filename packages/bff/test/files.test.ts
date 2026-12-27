/**
 * The files of the project (plan Appendix C): a folder of the project and the text of a file in it, read inside the project only. The
 * folder is a real one, in a temporary place: its files, a link out of it, a binary file. The tree does not follow a link; the content of
 * one that leads out is refused, and the secret it points to is never in an answer.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, opendir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { flipping } from "../../tools/test/support/flipper.ts";
import type { FileText, FileTree, NewPreview, PictureWish } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, BUILT, codeOf, dataOf, send } from "./support/web.ts";

const SECRET = "the secret of the other place";
const SECRET_VALUE = "value-kept-by-the-kernel-7731";
const ENV_VALUE = "TOKEN=value-in-a-file-of-secrets-5519";
const SECRET_NAMES = [
  ".env",
  ".env.local",
  "server.pem",
  "id_rsa",
  ".netrc",
  ".npmrc",
  "credentials.json",
];
const run = promisify(execFile);
let lab: Lab;
let folder: string;
let outside: string;
beforeAll(async () => {
  lab = await Lab.open();
  folder = await mkdtemp(join(tmpdir(), "bff-files-"));
  outside = await mkdtemp(join(tmpdir(), "bff-outside-"));
  await writeFile(join(folder, "a.txt"), "hello\r\nworld\r\n");
  await mkdir(join(folder, "dir"));
  await writeFile(join(folder, "dir", "b.md"), "# b\n");
  await writeFile(join(folder, "binary.bin"), Buffer.from([0x50, 0x00, 0x51]));
  await writeFile(join(outside, "secret.txt"), SECRET);
  await symlink(join(outside, "secret.txt"), join(folder, "escape.txt"));
  // A remote address in the git folder can hold a password: no path of the page reaches it, in any letter case, at any depth.
  await mkdir(join(folder, ".git"));
  await writeFile(
    join(folder, ".git", "config"),
    '[remote "origin"]\n\turl = https://user:pw@example.invalid/repo.git\n',
  );
  await mkdir(join(folder, "dir", ".git"));
  await writeFile(join(folder, "dir", ".git", "HEAD"), "ref: refs/heads/main\n");
  await mkdir(join(folder, "worktree"));
  await writeFile(join(folder, "worktree", ".git"), "gitdir: /somewhere/else\n");
  await symlink(join(folder, ".git", "config"), join(folder, "cfg-link"));
  // The secret that the kernel holds, written into a file of the project: the page must not show it.
  await writeFile(join(folder, "notes.txt"), `before ${SECRET_VALUE} after\n`);
  // Files whose names say that they hold secrets: listed as hidden, and never read. The example file is a placeholder, so it is shown.
  for (const name of SECRET_NAMES) await writeFile(join(folder, name), ENV_VALUE);
  await writeFile(join(folder, ".env.example"), "TOKEN=put-your-own-here\n");
});
afterAll(async () => {
  await lab.close();
  await rm(folder, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

const project = { id: "demo", name: "demo", branch: async () => "main" };

describe("the files of the project", () => {
  it("are listed as the folder has them, and a link is listed as a link and not followed", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const top = await browser.read<{ items: { path: string; kind: string }[]; truncated: boolean }>(
      "/files/tree",
    );
    const kinds = Object.fromEntries(top.items.map((item) => [item.path, item.kind]));
    expect(kinds).toMatchObject({ "a.txt": "file", dir: "dir", "escape.txt": "link" });
    expect(top.truncated).toBe(false);
    const inner = await browser.read<{ items: { path: string }[] }>("/files/tree?path=dir");
    expect(inner.items.map((item) => item.path)).toEqual(["dir/b.md"]);
  });

  it("gives the text of a file in the project, with its digest and its line ends", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const text = await browser.read<{ text: string; sha256: string; line_end: string }>(
      "/files/content?path=a.txt",
    );
    expect(text.text).toBe("hello\r\nworld\r\n");
    expect(text.line_end).toBe("\r\n");
    expect(text.sha256).toBe(createHash("sha256").update("hello\r\nworld\r\n").digest("hex"));
  });

  it("refuses a path out of the project, a link out of it, and a binary file, and says nothing of what is outside", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const up = await browser.get(
      `/files/content?path=${encodeURIComponent(`../${join(outside, "secret.txt")}`)}`,
    );
    expect([up.status, codeOf(up)]).toEqual([403, "ERR_PATH_OUTSIDE"]);
    const link = await browser.get("/files/content?path=escape.txt");
    expect([link.status, codeOf(link)]).toEqual([403, "ERR_PATH_OUTSIDE"]);
    expect(link.text).not.toContain(SECRET);
    const binary = await browser.get("/files/content?path=binary.bin");
    expect([binary.status, codeOf(binary)]).toEqual([400, "ERR_FILE_BINARY"]);
    const absolute = await browser.get(
      `/files/content?path=${encodeURIComponent(join(outside, "secret.txt"))}`,
    );
    expect([absolute.status, codeOf(absolute)]).toEqual([403, "ERR_PATH_OUTSIDE"]);
    const missing = await browser.get("/files/content?path=none.txt");
    expect([missing.status, codeOf(missing)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("is not there for a session of another project, and without a project folder the address has to name a run", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const other = await Browser.signIn(server, { projects: new Set(["other"]) });
    const hidden = await other.get("/files/tree");
    expect([hidden.status, codeOf(hidden)]).toEqual([404, "ERR_NOT_FOUND"]);
    const bare = await lab.serve();
    const none = await Browser.signIn(bare, ALL);
    const unbuilt = await none.get("/files/content?path=a.txt");
    expect([unbuilt.status, codeOf(unbuilt)]).toEqual([400, "ERR_NO_PROJECT"]);
  });

  it("of a run are read where the run works, also when the server stands in no project", async () => {
    await lab.run("run-elsewhere");
    await writeFile(join(lab.root, "of-the-run.md"), "# του run\n");
    const browser = await Browser.signIn(await lab.serve(), ALL);
    const text = await browser.read<FileText>(
      "/files/content?run=run-elsewhere&path=of-the-run.md",
    );
    expect(text).toMatchObject({ path: "of-the-run.md", text: "# του run\n", redacted: false });
    const tree = await browser.read<FileTree>("/files/tree?run=run-elsewhere");
    expect(tree.items.map(({ path }) => path)).toContain("of-the-run.md");
    const out = await browser.get("/files/content?run=run-elsewhere&path=../x");
    expect([out.status, codeOf(out)]).toEqual([403, "ERR_PATH_OUTSIDE"]);
    const none = await browser.get("/files/tree?run=run-nobody-knows");
    expect([none.status, codeOf(none)]).toEqual([404, "ERR_NOT_FOUND"]);
    const other = await Browser.signIn(browser.server, { projects: new Set(["other"]) });
    const foreign = await other.get("/files/content?run=run-elsewhere&path=of-the-run.md");
    expect([foreign.status, codeOf(foreign)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("the git folder is hidden at every depth, in any letter case, and a file in it, a link to it, or a file named .git is refused", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const hidden = await browser.get("/files/content?path=.git/config");
    expect([hidden.status, codeOf(hidden)]).toEqual([403, "ERR_PATH_HIDDEN"]);
    expect(hidden.text).not.toContain("example.invalid");
    // Refused by its name before any disk is looked at, so the case of the name does not matter on any file system.
    const upper = await browser.get("/files/content?path=.GIT/config");
    expect([upper.status, codeOf(upper)]).toEqual([403, "ERR_PATH_HIDDEN"]);
    const nested = await browser.get("/files/content?path=dir/.git/HEAD");
    expect([nested.status, codeOf(nested)]).toEqual([403, "ERR_PATH_HIDDEN"]);
    const worktree = await browser.get("/files/content?path=worktree/.git");
    expect([worktree.status, codeOf(worktree)]).toEqual([403, "ERR_PATH_HIDDEN"]);
    const link = await browser.get("/files/content?path=cfg-link");
    expect([link.status, codeOf(link)]).toEqual([403, "ERR_PATH_HIDDEN"]);
    expect(link.text).not.toContain("example.invalid");
    const folderPath = await browser.get("/files/tree?path=.git");
    expect([folderPath.status, codeOf(folderPath)]).toEqual([403, "ERR_PATH_HIDDEN"]);
    const inner = await browser.read<{ items: { path: string }[] }>("/files/tree?path=dir");
    expect(inner.items.map((item) => item.path)).toEqual(["dir/b.md"]);
    const top = await browser.read<{ items: { path: string }[] }>("/files/tree");
    expect(top.items.map((item) => item.path)).not.toContain(".GIT");
  });

  it("a secret that the kernel holds is not in the text of a file of the project: the page shows it replaced, and says so", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const set = await browser.change("POST", "/secrets", {
      command_id: "secret-files-0001",
      name: "files-probe",
      value: SECRET_VALUE,
    });
    expect(set.status).toBeLessThan(300);
    const text = await browser.read<{ text: string; sha256: string; redacted: boolean }>(
      "/files/content?path=notes.txt",
    );
    expect(text.text).not.toContain(SECRET_VALUE);
    expect(text.redacted).toBe(true);
    // The digest is the one of the real bytes, which the page can check against the file.
    expect(text.sha256).toBe(
      createHash("sha256").update(`before ${SECRET_VALUE} after\n`).digest("hex"),
    );
    const plain = await browser.read<{ text: string; redacted: boolean }>(
      "/files/content?path=a.txt",
    );
    expect(plain.redacted).toBe(false);
  });

  it("a file whose name says that it holds secrets is listed as hidden, and its text is refused whatever it holds", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const top = await browser.read<{ items: { path: string; kind: string; hidden: boolean }[] }>(
      "/files/tree",
    );
    const shown = Object.fromEntries(top.items.map((item) => [item.path, item]));
    for (const name of SECRET_NAMES)
      expect(shown[name]).toEqual({ path: name, kind: "file", hidden: true });
    expect(shown["a.txt"]).toEqual({ path: "a.txt", kind: "file", hidden: false });
    expect(shown[".env.example"]).toEqual({ path: ".env.example", kind: "file", hidden: false });
    for (const name of [".env", "server.pem"]) {
      const refused = await browser.get(`/files/content?path=${name}`);
      expect([refused.status, codeOf(refused)]).toEqual([403, "ERR_PATH_HIDDEN"]);
      expect(refused.text).not.toContain("value-in-a-file-of-secrets");
    }
    const example = await browser.read<{ text: string }>("/files/content?path=.env.example");
    expect(example.text).toBe("TOKEN=put-your-own-here\n");
  });

  it("a text file above 512 KiB is refused with its size, and one at that size is read, also when every sign grows in the kernel's line", async () => {
    // A control sign is written as six signs in the JSON of a line, so 512 KiB of them is 3 MiB: under the kernel's 4 MiB line.
    const limit = 512 * 1024;
    await writeFile(join(folder, "quotes-at-limit.txt"), '"'.repeat(limit));
    await writeFile(join(folder, "quotes-over.txt"), '"'.repeat(limit + 1));
    await writeFile(join(folder, "controls-at-limit.txt"), "\u0001".repeat(limit));
    await writeFile(join(folder, "controls-over.txt"), "\u0001".repeat(1 << 20));
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const quotes = await browser.read<{ text: string }>("/files/content?path=quotes-at-limit.txt");
    expect(quotes.text).toBe('"'.repeat(limit));
    const controls = await browser.read<{ text: string }>(
      "/files/content?path=controls-at-limit.txt",
    );
    expect(controls.text).toBe("\u0001".repeat(limit));
    for (const [name, size] of [
      ["quotes-over.txt", limit + 1],
      ["controls-over.txt", 1 << 20],
    ] as const) {
      const big = await browser.get(`/files/content?path=${name}`);
      expect([big.status, codeOf(big)]).toEqual([413, "ERR_FILE_TOO_LARGE"]);
      expect(big.text).toContain(`${size} bytes`);
      expect(big.text).toContain("open it at your computer");
    }
  });

  it("a folder of the project that is swapped for a link while the page reads through it gives nothing of what is outside", async () => {
    // The folder `inner` is a real folder when the page looks at its path, and a link to `race` outside the project while it reads.
    const inner = join(folder, "swap", "inner");
    const race = join(outside, "race");
    await mkdir(join(folder, "swap"), { recursive: true });
    await mkdir(race, { recursive: true });
    await writeFile(join(race, "target.txt"), "OUTSIDE-SECRET-8812");
    await writeFile(join(race, "outside-only-entry.txt"), "x");
    await mkdir(inner);
    await writeFile(join(inner, "target.txt"), "inside-text-4410");
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    // The folder is made a link only after the looks are on their way, and stays one until they have all answered.
    const toLink = async () => {
      await rm(inner, { recursive: true, force: true });
      await symlink(race, inner);
    };
    const toFolder = async () => {
      await unlink(inner);
      await mkdir(inner);
      await writeFile(join(inner, "target.txt"), "inside-text-4410");
    };
    const leaks: string[] = [];
    let swaps = 0;
    for (let batch = 0; batch < 12; batch++) {
      const looks = Promise.all(
        Array.from({ length: 16 }, (_, one) =>
          one % 2 === 0
            ? browser.get("/files/content?path=swap/inner/target.txt")
            : browser.get("/files/tree?path=swap/inner"),
        ),
      );
      for (let step = 0; step < 4; step += 1) await lstat(inner);
      await toLink();
      swaps += 1;
      const answers = await looks;
      await toFolder();
      swaps += 1;
      for (const [one, answer] of answers.entries()) {
        if (answer.text.includes("OUTSIDE-SECRET-8812")) leaks.push(`batch ${batch} look ${one}`);
        if (answer.text.includes("outside-only-entry")) leaks.push(`batch ${batch} look ${one}`);
      }
    }
    // The swap happened in every batch, so the looks were made on a folder that changed under them.
    expect(swaps).toBe(24);
    expect(leaks).toEqual([]);
  });

  it("a folder that a command turns into a link and back all the time shows only what is inside", async () => {
    const away = join(outside, "away");
    await mkdir(join(folder, "flips", "in"), { recursive: true });
    await mkdir(join(away, "in"), { recursive: true });
    for (const at of [".", "in"]) {
      await writeFile(join(folder, "flips", at, "a.txt"), "inside");
      await writeFile(join(away, at, "a.txt"), "OUTSIDE-SECRET-8813");
      await writeFile(join(away, at, "outside-only-entry.txt"), "x");
    }
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const flipper = await flipping(join(folder, "flips"), away);
    const shown = new Set<string>();
    try {
      // One browser asks 600 times in a minute at most.
      for (let round = 0; round < 140; round += 1)
        for (const answer of await Promise.all([
          browser.get("/files/content?path=flips/a.txt"),
          browser.get("/files/content?path=flips/in/a.txt"),
          browser.get("/files/tree?path=flips"),
          browser.get("/files/tree?path=flips/in"),
        ]))
          shown.add(
            /OUTSIDE-SECRET-8813|outside-only-entry/.exec(answer.text)?.[0] ?? `${answer.status}`,
          );
      expect(flipper.isWorking()).toBe(true);
    } finally {
      await flipper.stop();
    }
    expect([...shown].filter((one) => !/^\d+$/.test(one))).toEqual([]);
    expect(shown).toContain("200");
  }, 120_000);

  it("a folder of more than 500 entries shows the first 500 that the disk gives, in name order, and says that there are more", async () => {
    const many = join(folder, "many");
    await mkdir(many);
    for (let n = 0; n < 600; n++)
      await writeFile(join(many, `f-${String(n).padStart(3, "0")}.txt`), "x");
    // The order of the disk itself, as a program that does not sort the names sees it.
    const dir = await opendir(many);
    const disk: string[] = [];
    for await (const entry of dir) disk.push(entry.name);
    const expected = disk.slice(0, 500).sort();
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const listed = await browser.read<{ items: { path: string }[]; truncated: boolean }>(
      "/files/tree?path=many",
    );
    expect(listed.truncated).toBe(true);
    expect(listed.items.map((item) => item.path.slice("many/".length))).toEqual(expected);
  });

  it("a pipe in the project is refused at once: nothing waits for somebody to write into it", async () => {
    await run("mkfifo", [join(folder, "pipe")]);
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const answer = await browser.get("/files/content?path=pipe");
    expect([answer.status, codeOf(answer)]).toEqual([400, "ERR_PATH_KIND"]);
  });
});

describe("the pictures of the project", () => {
  // The smallest PNG that a browser draws: one point.
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const wish = (path: string, run?: string): PictureWish => ({
    ...{ kind: "picture", path, theme: "dark", language: "el" },
    ...(run === undefined ? {} : { run }),
  });
  const shownBy = async (browser: Browser, given: PictureWish): Promise<string> => {
    const asked = await browser.post("/files/preview", given);
    expect([asked.status, asked.status === 201 ? "" : codeOf(asked)]).toEqual([201, ""]);
    const answer = await send(browser.server, "GET", dataOf<NewPreview>(asked).path, {
      cookie: browser.cookie,
      "sec-fetch-site": "same-origin",
      "sec-fetch-dest": "iframe",
    });
    expect(answer.status).toBe(200);
    return answer.text;
  };

  beforeAll(async () => {
    await writeFile(join(folder, "dir", "point α.png"), PNG);
    await writeFile(join(folder, "no.png"), "<script>alert(1)</script>");
    await writeFile(join(folder, "looks.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    await writeFile(join(folder, "id_rsa.png"), PNG);
    await writeFile(join(outside, "point.png"), PNG);
    await symlink(join(outside, "point.png"), join(folder, "out.png"));
  });

  it("are sent with every byte of theirs, and the frame may load nothing else", async () => {
    const server = await lab.serve({ page: BUILT, ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const shown = await shownBy(browser, wish("dir/point α.png"));
    expect(shown).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
  });

  it("are not shown when a stored secret is in them, at any place, and with any beginning", async () => {
    const server = await lab.serve({ page: BUILT, ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    // A comment of a picture has any text. Each beginning gives the secret other letters in the address, which is written in base64. One
    // secret lies over the place where a question to the kernel ends and the next one begins, with so few letters before it that they alone
    // say nothing, and one is far behind it.
    const overTheEdge = 1_499_995 - PNG.length;
    for (const before of [0, 1, 2, overTheEdge, 5_000_000]) {
      const picture = Buffer.concat([PNG, Buffer.alloc(before), Buffer.from(SECRET_VALUE)]);
      await writeFile(join(folder, "says.png"), picture);
      const refused = await browser.post("/files/preview", wish("says.png"));
      expect([before, refused.status, codeOf(refused)]).toEqual([before, 403, "ERR_PATH_HIDDEN"]);
      expect(refused.text).not.toContain(SECRET_VALUE);
    }
  });

  it("of a run are read where the run works", async () => {
    await lab.run("run-with-a-picture");
    await writeFile(join(lab.root, "of-the-run.png"), PNG);
    const browser = await Browser.signIn(await lab.serve({ page: BUILT }), ALL);
    const shown = await shownBy(browser, wish("of-the-run.png", "run-with-a-picture"));
    expect(shown).toContain(PNG.toString("base64"));
    const other = await Browser.signIn(browser.server, { projects: new Set(["other"]) });
    const foreign = await other.post(
      "/files/preview",
      wish("of-the-run.png", "run-with-a-picture"),
    );
    expect([foreign.status, codeOf(foreign)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("that a run has kept of a web page are shown from the record, and to nobody who may not see the project", async () => {
    await lab.run("run-with-a-screenshot");
    const keep = async (bytes: Buffer): Promise<string> => {
      const { sha256 } = await lab.at.system.call("store.put_blob", {
        ...{ project_id: "demo", retention_class: "session", data_hex: bytes.toString("hex") },
      });
      return sha256;
    };
    const kept = (sha256: string, run = "run-with-a-screenshot") => ({
      ...({ kind: "picture", run, sha256, theme: "dark", language: "el" } as const),
    });
    const browser = await Browser.signIn(await lab.serve({ page: BUILT }), ALL);
    const sha256 = await keep(PNG);
    expect(await shownBy(browser, kept(sha256))).toContain(
      `data:image/png;base64,${PNG.toString("base64")}`,
    );
    const refused = async (by: Browser, given: object) => {
      const answer = await by.post("/files/preview", given);
      expect(answer.text).not.toContain(SECRET_VALUE);
      return [answer.status, codeOf(answer)];
    };
    const words = await keep(Buffer.from("<script>alert(1)</script>"));
    expect(await refused(browser, kept(words))).toEqual([415, "ERR_NO_PICTURE"]);
    const says = await keep(Buffer.concat([PNG, Buffer.from(`x${SECRET_VALUE}`)]));
    expect(await refused(browser, kept(says))).toEqual([403, "ERR_PATH_HIDDEN"]);
    expect(await refused(browser, kept("0".repeat(64)))).toEqual([404, "ERR_NOT_FOUND"]);
    expect(await refused(browser, kept("../a.txt"))).toEqual([404, "ERR_NOT_FOUND"]);
    // Without its run nobody could say whose picture it is, and with a file beside it nobody knows which of both is meant.
    const { run: _, ...alone } = kept(sha256);
    expect((await refused(browser, alone))[0]).toBe(400);
    expect((await refused(browser, { ...kept(sha256), path: "dir/point α.png" }))[0]).toBe(400);
    const other = await Browser.signIn(browser.server, { projects: new Set(["other"]) });
    expect(await refused(other, kept(sha256))).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("are told from what only has the name of one, and the rules for every file hold for them too", async () => {
    const server = await lab.serve({ page: BUILT, ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const refused = async (path: string) => {
      const answer = await browser.post("/files/preview", wish(path));
      return [path, answer.status, codeOf(answer)];
    };
    for (const [path, status, code] of [
      ["no.png", 415, "ERR_NO_PICTURE"],
      // It is a page of its own, and it is shown as one, from its text.
      ["looks.svg", 415, "ERR_NO_PICTURE"],
      ["a.txt", 415, "ERR_NO_PICTURE"],
      ["none.png", 404, "ERR_NOT_FOUND"],
      ["dir", 400, "ERR_PATH_KIND"],
      ["out.png", 403, "ERR_PATH_OUTSIDE"],
      ["../x.png", 403, "ERR_PATH_OUTSIDE"],
      [".git/config", 403, "ERR_PATH_HIDDEN"],
      ["id_rsa", 403, "ERR_PATH_HIDDEN"],
    ] as const)
      expect(await refused(path)).toEqual([path, status, code]);
    const empty = await browser.post("/files/preview", { ...wish("a.png"), path: "" });
    expect(empty.status).toBe(400);
  });

  it("wait for their frame only up to a size that a computer has room for", async () => {
    // The largest file that the tools read is 8 MiB, and 11 million letters as an address: four have room, a fifth waits for a frame to open.
    const largest = Buffer.concat([PNG, Buffer.alloc((8 << 20) - PNG.length)]);
    await writeFile(join(folder, "largest.png"), largest);
    await writeFile(join(folder, "too-large.png"), Buffer.concat([largest, Buffer.alloc(1)]));
    const server = await lab.serve({
      page: BUILT,
      ports: { ...lab.ports, project, root: folder },
    });
    const browser = await Browser.signIn(server, ALL);
    const ask = (path: string) => browser.post("/files/preview", wish(path));
    const first = await ask("largest.png");
    const others = [await ask("largest.png"), await ask("largest.png"), await ask("largest.png")];
    expect([first, ...others].map(({ status }) => status)).toEqual([201, 201, 201, 201]);
    const fifth = await ask("largest.png");
    expect([fifth.status, codeOf(fifth)]).toEqual([429, "ERR_TOO_MANY"]);
    await send(server, "GET", dataOf<NewPreview>(first).path, {
      cookie: browser.cookie,
      "sec-fetch-site": "same-origin",
      "sec-fetch-dest": "iframe",
    });
    expect((await ask("largest.png")).status).toBe(201);
    const above = await ask("too-large.png");
    expect([above.status, codeOf(above)]).toEqual([413, "ERR_FILE_TOO_LARGE"]);
  });
});
