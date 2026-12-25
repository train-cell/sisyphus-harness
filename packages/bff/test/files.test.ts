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
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf } from "./support/web.ts";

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

const project = { id: "demo", name: "demo", branch: "main" };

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

  it("is not there for a session of another project, and not built without a project folder", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const other = await Browser.signIn(server, { projects: new Set(["other"]) });
    const hidden = await other.get("/files/tree");
    expect([hidden.status, codeOf(hidden)]).toEqual([404, "ERR_NOT_FOUND"]);
    const bare = await lab.serve();
    const none = await Browser.signIn(bare, ALL);
    const unbuilt = await none.get("/files/content?path=a.txt");
    expect([unbuilt.status, codeOf(unbuilt)]).toEqual([501, "ERR_UNAVAILABLE"]);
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
