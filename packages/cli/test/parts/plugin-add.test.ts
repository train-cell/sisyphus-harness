/**
 * `plugin add FOLDER --license TEXT [--rights a,b]` (plan §12, addition), with the real kernel, the real kit and the real store. A person is
 * simulated at a terminal (`isTerminal` with `replies`): what is typed is the answer to the question. Nothing of the gate is written by the command,
 * so the gate is not run here; the candidate is read from the kernel.
 * stands in: none in this file. The gate's own work is the kernel's.
 */
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource } from "@harness/organ-sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, HOOK_PLACE, type Texts } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

const TEMPLATE = fileURLToPath(
  new URL("../../../../templates/organs/skill_hook_template", import.meta.url),
);
const GREEK = { LC_ALL: "", LC_MESSAGES: "", LANG: "el_GR.UTF-8" };
const scratch: string[] = [];

/** The skill template as a living part of the ID: its organ.json names the ID, and every other file is the template's own bytes. */
function templateAs(id: string, purpose: string): Texts {
  const texts = folderTexts(TEMPLATE);
  const organ = JSON.parse(texts["organ.json"] ?? "{}") as Record<string, unknown>;
  organ.organ_id = id;
  organ.purpose = purpose;
  // The files that organ.json lists are the content files, as the kit writes them when it reads a folder.
  organ.files = Object.keys(texts)
    .filter((path) => path !== "organ.json")
    .sort((a, b) => (a < b ? -1 : 1))
    .map((path) => {
      const bytes = Buffer.from(texts[path] ?? "", "utf8");
      return {
        path,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
        executable: false,
      };
    });
  return { ...texts, "organ.json": `${JSON.stringify(organ, null, 2)}\n` };
}

/** A plugin of somebody else: a copy of a folder, with its ID changed and its organ.json edited by the test. */
function stranger(
  origin: string,
  id: string,
  edit: (organ: Record<string, unknown>) => void = () => {},
): string {
  const folder = mkdtempSync(join(tmpdir(), "stranger-"));
  scratch.push(folder);
  cpSync(origin, folder, { recursive: true });
  const organ = JSON.parse(readFileSync(join(folder, "organ.json"), "utf8")) as Record<
    string,
    unknown
  >;
  organ.organ_id = id;
  edit(organ);
  writeFileSync(join(folder, "organ.json"), `${JSON.stringify(organ, null, 2)}\n`);
  return folder;
}

/** The candidate that the command proposed for a plugin, and the digest of the organ.json that the store holds for it. */
async function candidateOf(shop: Workshop, id: string) {
  const { items } = await shop.at.system.call("promotion.candidates", {
    artifact_id: id,
    limit: 100,
  });
  const found = items.find(({ candidate }) => candidate.candidate_id.startsWith(`add-${id}-`));
  if (found === undefined) return null;
  const manifest = await shop.at.system.call("store.get_manifest", {
    artifact_id: id,
    sha256: found.candidate.candidate_sha256,
  });
  const organFile = manifest.files.find(({ path }: { path: string }) => path === "organ.json");
  return { candidate: found.candidate, organSha256: organFile?.sha256 as string | undefined };
}

/**
 * The digest of the organ.json that the store must hold for this folder with these rights: the kit's own reading of the folder, with only
 * the rights that are allowed. The store holds bytes, not a reading, so the digest is what says which rights it holds.
 */
function organDigestOf(folder: string, rights: readonly string[]): string {
  const plugin = loadSource(folder);
  const manifest = {
    ...plugin.manifest,
    permissions: plugin.manifest.permissions.filter(({ permission }) =>
      rights.includes(permission),
    ),
  };
  return createHash("sha256")
    .update(`${JSON.stringify(manifest, null, 2)}\n`)
    .digest("hex");
}

const liveOf = async (shop: Workshop, id: string) =>
  (await shop.at.system.call("store.list_artifacts", { limit: 200 })).items.find(
    (one: { artifact_id: string }) => one.artifact_id === id,
  ) ?? null;

afterAll(() => {
  for (const folder of scratch) rmSync(folder, { recursive: true, force: true });
});

describe("a plugin of somebody else, added as a candidate", () => {
  let shop: Workshop;

  beforeAll(async () => {
    shop = await Workshop.open({ keepsSecrets: true });
    // The owner's switches for growth and for changes are on, as in the other tests of a gate; the gate refuses without them.
    await Changes.in(shop);
    await shop.scene([says(text("Έτοιμο."))]);
  }, 600_000);
  afterEach(closeReplays);
  afterAll(() => shop.close());

  it("a whole add with a yes: stored as a candidate and checked, and it is not in use", async () => {
    const folder = stranger(TEMPLATE, "guest-guard");
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
      isTerminal: true,
      replies: [["with these rights?", "y"]],
    });
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.screen).toContain("NOT in use");
    const stored = await candidateOf(shop, "guest-guard");
    expect(stored?.candidate.candidate_id.startsWith("add-guest-guard-")).toBe(true);
    expect((await candidateOf(shop, "guest-guard"))?.organSha256).toBe(
      organDigestOf(folder, ["process_exec"]),
    );
    // The store has the ID as a candidate, with no live version: nothing is in use.
    expect((await liveOf(shop, "guest-guard"))?.current_sha256 ?? null).toBeNull();
  }, 300_000);

  it("a no: nothing is stored", async () => {
    const folder = stranger(TEMPLATE, "guest-no");
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
      isTerminal: true,
      replies: [["with these rights?", "n"]],
    });
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.out).toContain("Not added");
    expect(await candidateOf(shop, "guest-no")).toBeNull();
  }, 300_000);

  it("nobody there: exit 3, and nothing is stored", async () => {
    const folder = stranger(TEMPLATE, "guest-nobody");
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"]);
    expect(done.exit, done.out + done.err).toBe(3);
    expect(await candidateOf(shop, "guest-nobody")).toBeNull();
  }, 300_000);

  it("fewer rights than asked: the stored organ.json holds only the rights the owner allows", async () => {
    const folder = stranger(TEMPLATE, "guest-fewer", (organ) => {
      organ.permissions = [
        { permission: "process_exec", scopes: ["entry.mjs"] },
        { permission: "fs_read", scopes: ["."] },
      ];
    });
    const done = await shop.cli(
      ["plugin", "add", folder, "--license", "MIT", "--rights", "process_exec"],
      {
        isTerminal: true,
        replies: [["with these rights?", "y"]],
      },
    );
    expect(done.exit, done.out + done.err).toBe(0);
    // The stored organ.json is the one with only the allowed right: its digest is that of the organ with process_exec alone.
    const stored = await candidateOf(shop, "guest-fewer");
    expect(stored?.organSha256).toBe(organDigestOf(folder, ["process_exec"]));
    expect(stored?.organSha256).not.toBe(organDigestOf(folder, ["process_exec", "fs_read"]));
  }, 300_000);

  it("a right that the plugin does not declare is refused, and nothing is stored", async () => {
    const folder = stranger(TEMPLATE, "guest-undeclared");
    const done = await shop.cli([
      "plugin",
      "add",
      folder,
      "--license",
      "MIT",
      "--rights",
      "network_connect",
    ]);
    expect(done.exit).not.toBe(0);
    expect(done.out + done.err).toContain("ERR_RIGHT_NOT_DECLARED");
    expect(await candidateOf(shop, "guest-undeclared")).toBeNull();
  }, 300_000);

  it("no licence: refused, with the way to give one; nothing is stored", async () => {
    const folder = stranger(TEMPLATE, "guest-licence");
    const done = await shop.cli(["plugin", "add", folder]);
    expect(done.exit).not.toBe(0);
    expect(done.out + done.err).toContain("--license");
    expect(await candidateOf(shop, "guest-licence")).toBeNull();
  }, 300_000);

  it("a file changed between the look and the yes: refused by the pin, and nothing is stored", async () => {
    const folder = stranger(TEMPLATE, "guest-changed");
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
      isTerminal: true,
      replies: [
        [
          "with these rights?",
          () => {
            writeFileSync(
              join(folder, "entry.mjs"),
              `${readFileSync(join(folder, "entry.mjs"), "utf8")}\n// changed\n`,
            );
            return "y";
          },
        ],
      ],
    });
    expect(done.exit).not.toBe(0);
    expect(done.out + done.err).toContain("ERR_DIGEST");
    expect(await candidateOf(shop, "guest-changed")).toBeNull();
  }, 300_000);

  it("a plugin that the kit refuses: refused, and nothing is stored", async () => {
    const folder = stranger(TEMPLATE, "guest-broken", (organ) => {
      organ.prompt_cost_tokens = 1;
    });
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
      isTerminal: true,
      replies: [["with these rights?", "y"]],
    });
    expect(done.exit).not.toBe(0);
    expect(done.out + done.err).toMatch(/prompt/);
    expect(await candidateOf(shop, "guest-broken")).toBeNull();
  }, 300_000);

  it("in Greek, from the skill template, by hand: the words and the question are Greek", async () => {
    const folder = stranger(TEMPLATE, "guest-skill", (organ) => {
      organ.purpose = "Ένας φύλακας που γράφει ελληνικά.";
    });
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
      env: { ...shop.env, ...GREEK },
      isTerminal: true,
      replies: [["με αυτά τα δικαιώματα;", "y"]],
    });
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.screen).toContain("ΔΕΝ χρησιμοποιείται");
    expect(await candidateOf(shop, "guest-skill")).not.toBeNull();
  }, 300_000);
});

describe("a second version of a plugin that is living", () => {
  let shop: Workshop;

  beforeAll(async () => {
    shop = await Workshop.open({ keepsSecrets: true });
    const changes = await Changes.in(shop);
    await shop.scene([says(text("Έτοιμο."))]);
    await changes.tried(
      "grown-guard-1",
      "grown-guard",
      templateAs("grown-guard", "Ένας φύλακας, πρώτη έκδοση."),
      HOOK_PLACE,
    );
  }, 900_000);
  afterEach(closeReplays);
  afterAll(() => shop.close());

  it("the same rights: the question names only the new version", async () => {
    const folder = stranger(TEMPLATE, "grown-guard", (organ) => {
      organ.purpose = "Ένας φύλακας, νέα έκδοση.";
    });
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
      isTerminal: true,
      replies: [["Add this new version", "y"]],
    });
    // The question names only the new version. The gate then holds a repair to the rights that the living version has: a changed
    // purpose is a change in organ.json, which the kernel counts as something new (ERR_MORE_RIGHTS), so the gate refuses it.
    expect(done.screen).toContain("A new version of grown-guard");
    expect(done.screen).not.toContain("Rights it asks for");
    expect(done.exit).not.toBe(0);
    expect(done.screen).toContain("ERR_MORE_RIGHTS");
  }, 300_000);

  it("more rights: the old version must be put away first, and the new right is marked before the question", async () => {
    const folder = stranger(TEMPLATE, "grown-guard", (organ) => {
      organ.permissions = [
        { permission: "process_exec", scopes: ["entry.mjs"] },
        { permission: "fs_read", scopes: ["."] },
      ];
    });
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
      isTerminal: true,
      replies: [["Add this new version", "n"]],
    });
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.screen).toContain("plugin off grown-guard");
    expect(done.screen).toContain("(new)");
    expect(done.screen.indexOf("plugin off grown-guard")).toBeLessThan(
      done.screen.indexOf("Add this new version"),
    );
  }, 300_000);
});
