/**
 * A file with a key that the kernel keeps: whoever reads it is shown stars, and the stars never take the place of the key (plan Appendix B,
 * "Redaction"). The kernel, its store of keys, the file and the program for code are real.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { FormatName } from "../src/code-intel/formats.ts";
import { shortDigest } from "../src/files/edit-format.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { closeKernelWorlds, type KernelWorld, kernelWorld } from "./support/kernel-world.ts";
import { read } from "./support/world.ts";

afterEach(closeKernelWorlds);

/** Its form says to nobody that it is a key. */
const KEY = ["demoZq81", "Lm3Rt5Yv".repeat(3)].join("");
const FILE = `# notes\nDB=${KEY}\nPORT=1\n`;
const NAME = "compose.txt";

async function withKey(text = FILE, format?: FormatName): Promise<KernelWorld> {
  const at = await kernelWorld(
    { [NAME]: text },
    {},
    format === undefined ? {} : { code: { format } },
  );
  await at.owner.call("trust.secret_set", { name: "demo-key", value: KEY });
  return at;
}
const digest = (text: string) => shortDigest(sha256Of(text));

describe("a key that a reader was not shown", () => {
  it("is not lost when the whole file is written back", async () => {
    const { call, root } = await withKey();
    for (const text of [
      "# notes\nDB=***\nPORT=2\n",
      "DB=*** # main\n",
      // Also when the stars of the person go at the same time.
      "PORT=1\nDB=***",
    ]) {
      const done = await call("write", { path: NAME, text, digest: digest(FILE) });
      expect([done.ok, done.code], done.text).toEqual([false, "ERR_EDIT_INVALID"]);
      expect(done.text).toContain(`${NAME} has a key that you were not shown`);
      expect(read(root, NAME)).toBe(FILE);
    }
    // Without the stars nothing is lost by accident.
    const text = "# notes\nPORT=1\n";
    const done = await call("write", { path: NAME, text, digest: digest(FILE) });
    expect([done.ok, read(root, NAME)], done.text).toEqual([true, text]);
  });

  it("is not lost by an edit of its line, in any form", async () => {
    for (const [format, values] of [
      [undefined, { digest: digest(FILE), edits: [{ from: 2, text: "DB=*** # main" }] }],
      ["patch", { patch: "@@ -1,3 +1,3 @@\n # notes\n-DB=***\n+DB=*** # main\n PORT=1\n" }],
      ["replace", { edits: [{ old: "DB=***", text: "DB=*** # main" }] }],
    ] as const) {
      const { call, root } = await withKey(FILE, format);
      const done = await call("edit", { path: NAME, ...values });
      expect(done.ok, `${format}: ${done.text}`).toBe(false);
      expect(read(root, NAME)).toBe(FILE);
    }
    const { call, root } = await withKey(FILE, "anchored");
    const [, from = ""] = /(\S+)\|DB=/.exec((await call("read", { path: NAME })).text) ?? [];
    const edits = [{ from, text: "DB=*** # main" }];
    const done = await call("edit", { path: NAME, digest: digest(FILE), edits });
    expect([done.ok, done.code], done.text).toEqual([false, "ERR_EDIT_INVALID"]);
    expect(read(root, NAME)).toBe(FILE);
  });

  it("is told as gone when the stars come into another file, and stars of a comment or of Markdown are none", async () => {
    const { call, root } = await withKey();
    const REMARK =
      'if "***" stands here in place of a stored key, the real one is not in this file';
    const moved = await call("write", { path: "moved.txt", text: "DB=***\nPORT=1\n" });
    expect([moved.ok, read(root, "moved.txt")]).toEqual([true, "DB=***\nPORT=1\n"]);
    expect(moved.text).toContain(REMARK);
    const markup = { path: "moved.xml", text: "<password>***</password>\n" };
    expect((await call("write", markup)).text).toContain(REMARK);
    const own = "/*** settings ***/\n***\n  ***\nso ***very*** big\n";
    const plain = await call("write", { path: "own.md", text: own });
    expect([plain.ok, plain.text.includes(REMARK)], plain.text).toEqual([true, false]);
    const edits = [{ from: 2, text: 'key: "***"' }];
    const edited = await call("edit", { path: "own.md", digest: digest(own), edits });
    expect([edited.ok, edited.text.includes(REMARK)], edited.text).toEqual([true, true]);
  });

  it("is not in the record of a call that a script makes", async () => {
    const { call, events } = await withKey();
    const script = `await tools.write({ path: "${KEY}.txt", text: "1\\n" }); return 1`;
    const done = await call("code", { script });
    expect(done.ok, done.text).toBe(true);
    const summaries = (await events("inside_call")).map(({ summary }) => String(summary));
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toContain("***.txt");
    expect(summaries[0]).not.toContain(KEY);
  });

  it("holds no other edit up, also in a file that has stars of its own", async () => {
    const own = `/*** settings ***/\nDB=***\n${FILE}`;
    const { call, root } = await withKey(own);
    const edit = async (now: string, line: object) =>
      call("edit", { path: NAME, digest: digest(now), edits: [line] });
    const beside = await edit(own, { from: 5, text: "PORT=2 # *** new" });
    const changed = own.replace("PORT=1", "PORT=2 # *** new");
    expect([beside.ok, read(root, NAME)], beside.text).toEqual([true, changed]);
    // A second line like the one that was there before is one more.
    const twice = await edit(changed, { from: 4, text: "DB=***" });
    expect([twice.ok, read(root, NAME)], twice.text).toEqual([false, changed]);
    const without = await edit(changed, { from: 4, text: "" });
    expect(without.ok, without.text).toBe(true);
    expect(read(root, NAME)).not.toContain(KEY);
  });
});
