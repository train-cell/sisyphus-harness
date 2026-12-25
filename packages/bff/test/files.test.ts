/**
 * The files of the project (plan Appendix C): a folder of the project and the text of a file in it, read inside the project only. The
 * folder is a real one, in a temporary place: its files, a link out of it, a binary file. The tree does not follow a link; the content of
 * one that leads out is refused, and the secret it points to is never in an answer.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

  it("a pipe in the project is refused at once: nothing waits for somebody to write into it", async () => {
    await run("mkfifo", [join(folder, "pipe")]);
    const server = await lab.serve({ ports: { ...lab.ports, project, root: folder } });
    const browser = await Browser.signIn(server, ALL);
    const answer = await browser.get("/files/content?path=pipe");
    expect([answer.status, codeOf(answer)]).toEqual([400, "ERR_PATH_KIND"]);
  });
});
