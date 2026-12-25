/**
 * The files of the project (plan Appendix C): a folder of the project and the text of a file in it, read inside the project only. The
 * folder is a real one, in a temporary place: its files, a link out of it, a binary file. The tree does not follow a link; the content of
 * one that leads out is refused, and the secret it points to is never in an answer.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf } from "./support/web.ts";

const SECRET = "the secret of the other place";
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
});
