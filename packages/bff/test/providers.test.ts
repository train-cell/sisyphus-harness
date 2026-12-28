/**
 * The setup of the person through the `site` port (plan Appendix C): the providers and their models, and the persona file. The kernel is
 * real: a key is set in it, and the page learns only that it is set. The files of the person are not in the server's tests: the
 * command line reads and writes them with its own functions, and packages/cli/test/web/site.test.ts runs those on a real home.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Site, SiteModels, SiteModelsWrite } from "../src/ports.ts";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf } from "./support/web.ts";

const KEY_VALUE = "value-kept-by-the-kernel-4410";
let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(async () => {
  await lab.close();
});

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * stands in: the files of the person's home (`config/models.json`, `SOUL.md`), which the command line reads and writes with its own
 * functions. This keeps them in memory only so that the routes are tested here; the real files are tested by the command line's tests.
 */
function homeStandIn(): Site {
  let state: SiteModelsWrite = { default: null, providers: [] };
  let revision: string | null = null;
  let soul = "";
  let soulRevision: string | null = null;
  let soulPrevious: string | null = null;
  const viewOf = (): SiteModels => ({
    revision,
    default: state.default,
    providers: state.providers.map((provider) => ({
      id: provider.id,
      dialect: provider.dialect,
      base_url: provider.base_url,
      secret: provider.secret,
      models: provider.models.map((model) => ({
        ...{ ...model, most_tokens_per_picture: null, efforts: null, priced: false },
      })),
    })),
    routing: null,
    ask_ports: [8080],
    ...{ aliases: [], aliases_problem: null },
  });
  return {
    models: async () => viewOf(),
    changeModels: async (expected, next) => {
      if (expected !== revision) return { kind: "stale", revision };
      if (
        next.default !== null &&
        !next.providers.some((p) => next.default?.startsWith(`${p.id}/`))
      )
        return {
          kind: "refused",
          reason: `default names "${next.default}", which is not in the file`,
        };
      state = next;
      revision = digest(JSON.stringify(next));
      return { kind: "written", models: viewOf() };
    },
    soul: async () => ({ text: soul, revision: soulRevision, previous: soulPrevious }),
    // A token for each four letters: enough to see the limit without a tokenizer.
    soulCount: async (text) => ({ kind: "counted", tokens: Math.ceil(text.length / 4) }),
    writeSoul: async (expected, text) => {
      if (expected !== soulRevision) return { kind: "stale", revision: soulRevision };
      if (soul !== "") soulPrevious = soul;
      soul = text;
      soulRevision = digest(text);
      return { kind: "written", revision: soulRevision };
    },
  };
}

const labProvider = {
  id: "lab",
  dialect: "openai" as const,
  base_url: "http://127.0.0.1:9/v1",
  secret: "lab-key",
  models: [{ id: "small", context_window: 8192, max_output_tokens: 512 }],
};

describe("the setup of the person through the site port", () => {
  it("lists the providers with the name of the key and whether the kernel has it, and never the value", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, site: homeStandIn() } });
    const browser = await Browser.signIn(server, ALL);
    const put = await browser.change("PUT", "/providers", {
      command_id: "providers-keys-0001",
      expected_revision: null,
      default: "lab/small",
      providers: [labProvider],
    });
    expect(put.status).toBeLessThan(300);
    const before = await browser.read<{
      providers: { key: { name: string; is_set: boolean } | null }[];
    }>("/providers");
    expect(before.providers[0]?.key).toEqual({ name: "lab-key", is_set: false });
    const set = await browser.change("POST", "/secrets", {
      command_id: "secret-prov-0001",
      name: "lab-key",
      value: KEY_VALUE,
    });
    expect(set.status).toBeLessThan(300);
    const after = await browser.get("/providers");
    expect(after.text).toContain('"is_set":true');
    expect(after.text).not.toContain(KEY_VALUE);
  });

  it("writes the providers only with the revision that was read; a stale one is refused with a code, and the same command gives the same answer", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, site: homeStandIn() } });
    const browser = await Browser.signIn(server, ALL);
    const first = await browser.change("PUT", "/providers", {
      command_id: "providers-write-0001",
      expected_revision: null,
      default: "lab/small",
      providers: [labProvider],
    });
    expect(first.status).toBe(200);
    const again = await browser.change("PUT", "/providers", {
      command_id: "providers-write-0001",
      expected_revision: null,
      default: "lab/small",
      providers: [labProvider],
    });
    expect(again.text).toBe(first.text);
    const stale = await browser.change("PUT", "/providers", {
      command_id: "providers-write-0002",
      expected_revision: null,
      default: null,
      providers: [],
    });
    expect([stale.status, codeOf(stale)]).toEqual([409, "ERR_STALE_BASE"]);
  });

  // The second form of OpenAI is a form of its own, so the
  // page can set it up and read it back, and nothing else is a form.
  it("sets up the second form of OpenAI, reads it back, and refuses another name for a form", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, site: homeStandIn() } });
    const browser = await Browser.signIn(server, ALL);
    const responses = { ...labProvider, id: "lab-responses", dialect: "openai-responses" };
    const put = await browser.change("PUT", "/providers", {
      command_id: "providers-form-0001",
      expected_revision: null,
      default: null,
      providers: [responses],
    });
    expect(put.status).toBe(200);
    const read = await browser.read<{ providers: { dialect: string }[] }>("/providers");
    expect(read.providers.map(({ dialect }) => dialect)).toEqual(["openai-responses"]);
    const other = await browser.change("PUT", "/providers", {
      command_id: "providers-form-0002",
      expected_revision: null,
      default: null,
      providers: [{ ...labProvider, dialect: "openai-response" }],
    });
    expect(other.status).toBe(400);
    expect(other.text).toContain("openai-responses");
  });

  it("refuses a default that is not in the file, and a field that is not known", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, site: homeStandIn() } });
    const browser = await Browser.signIn(server, ALL);
    const refused = await browser.change("PUT", "/providers", {
      command_id: "providers-refuse-0001",
      expected_revision: null,
      default: "nobody/none",
      providers: [labProvider],
    });
    expect(refused.status).toBe(400);
    const unknown = await browser.change("PUT", "/providers", {
      command_id: "providers-refuse-0002",
      expected_revision: null,
      default: null,
      providers: [],
      api_key: "not-a-field",
    });
    expect(unknown.status).toBe(400);
  });

  it("lists the models as provider/model, with their sizes", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, site: homeStandIn() } });
    const browser = await Browser.signIn(server, ALL);
    await browser.change("PUT", "/providers", {
      command_id: "providers-models-0001",
      expected_revision: null,
      default: "lab/small",
      providers: [labProvider],
    });
    const listed = await browser.read<{ items: { ref: string; context_window: number }[] }>(
      "/providers/models",
    );
    expect(listed.items).toEqual([
      expect.objectContaining({ ref: "lab/small", context_window: 8192 }),
    ]);
  });

  it("the persona file is read whole, and a write names the digest that was read", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, site: homeStandIn() } });
    const browser = await Browser.signIn(server, ALL);
    const empty = await browser.read<{ text: string; revision: string | null }>("/soul");
    expect(empty).toEqual({ text: "", revision: null, previous: null, redacted: false });
    const written = await browser.change("PUT", "/soul", {
      command_id: "soul-write-0001",
      expected_revision: null,
      text: "# Ada\n\nWrites short notes.\n",
    });
    expect(written.status).toBe(200);
    const stale = await browser.change("PUT", "/soul", {
      command_id: "soul-write-0002",
      expected_revision: null,
      text: "other\n",
    });
    expect([stale.status, codeOf(stale)]).toEqual([409, "ERR_STALE_BASE"]);
    const big = await browser.change("PUT", "/soul", {
      command_id: "soul-write-0003",
      expected_revision: empty.revision,
      text: "x".repeat(70_000),
    });
    expect(big.status).toBe(400);
  });

  it("a persona of more than 1,000 tokens is refused before anything is written, and the count is said", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, site: homeStandIn() } });
    const browser = await Browser.signIn(server, ALL);
    // The stand-in counts a token for each four letters: 4,004 letters are 1,001 tokens.
    const over = await browser.change("PUT", "/soul", {
      command_id: "soul-write-0004",
      expected_revision: null,
      text: "x".repeat(4_004),
    });
    expect([over.status, codeOf(over)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const after = await browser.read<{ text: string }>("/soul");
    expect(after.text).toBe("");
    const counted = await browser.change("POST", "/soul/count", { text: "x".repeat(4_000) });
    expect(counted.status).toBe(200);
  });

  it("the version before the last change is kept, so that the page can go back to it", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, site: homeStandIn() } });
    const browser = await Browser.signIn(server, ALL);
    const first = await browser.change("PUT", "/soul", {
      command_id: "soul-write-0005",
      expected_revision: null,
      text: "# Ada\n",
    });
    expect(first.status).toBe(200);
    const now = await browser.read<{ revision: string | null }>("/soul");
    const second = await browser.change("PUT", "/soul", {
      command_id: "soul-write-0006",
      expected_revision: now.revision,
      text: "# Bea\n",
    });
    expect(second.status).toBe(200);
    const read = await browser.read<{ text: string; previous: string | null }>("/soul");
    expect([read.text, read.previous]).toEqual(["# Bea\n", "# Ada\n"]);
  });

  it("going back to a version with a stored secret in it is refused, and no stars come into the file", async () => {
    const site = homeStandIn();
    const server = await lab.serve({ ports: { ...lab.ports, site } });
    const browser = await Browser.signIn(server, ALL);
    await browser.change("POST", "/secrets", {
      command_id: "secret-soul-0001",
      name: "lab-key",
      value: KEY_VALUE,
    });
    const first = await site.writeSoul(null, `Call me Ada. ${KEY_VALUE}`);
    if (first.kind !== "written") throw new Error("not written");
    await site.writeSoul(first.revision, "Call me Ada.");
    const seen = await browser.read<{ previous: string; revision: string; redacted: boolean }>(
      "/soul",
    );
    expect(seen.previous).not.toContain(KEY_VALUE);
    expect(seen.redacted).toBe(true);
    const back = await browser.change("PUT", "/soul", {
      command_id: "soul-back-0001",
      expected_revision: seen.revision,
      text: seen.previous,
    });
    expect([back.status, codeOf(back)]).toEqual([409, "ERR_HAS_SECRET"]);
    expect((await site.soul()).text).toBe("Call me Ada.");
    // Stars that a person writes are no hidden secret, also while the version before has one.
    const own = await browser.change("PUT", "/soul", {
      command_id: "soul-back-0002",
      expected_revision: seen.revision,
      text: "*** Call me Ada. ***",
    });
    expect(own.status).toBe(200);
  });

  it("without a reading of the setup, the rows answer unavailable with the reason", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server, ALL);
    const answer = await browser.get("/providers");
    expect([answer.status, codeOf(answer)]).toEqual([501, "ERR_UNAVAILABLE"]);
    const soul = await browser.get("/soul");
    expect([soul.status, codeOf(soul)]).toEqual([501, "ERR_UNAVAILABLE"]);
  });
});
