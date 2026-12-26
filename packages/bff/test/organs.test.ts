/**
 * The plugins of the page (plan §11; M7.4 R27 and R28): what the terminal's `plugins` command accounts, and the refusal of an archive of a
 * plugin that is pinned or that a run works with. The engine is a port here: the test gives the view that it would give.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Site } from "../src/index.ts";
import type { SiteOrgan, SiteOrgansView } from "../src/ports.ts";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const numbers = {
  uses: 0,
  errors: 0,
  wrong: 0,
  offered: 0,
  days_in_state: 0,
  prompt_tokens_30d: null,
};
const organ = (organ_id: string, extra: Partial<SiteOrgan> = {}): SiteOrgan => ({
  organ_id,
  kind: "toolpack",
  kind_text: "tool pack",
  state: "active",
  state_text: "in use",
  ring: "ring_1",
  pinned: false,
  at_work: false,
  numbers,
  reason: "used",
  reason_text: "used",
  why_stays: null,
  ...extra,
});
const answered = (organs: SiteOrgan[]): SiteOrgansView => ({
  kind: "answered",
  switched_on: true,
  evolves: true,
  automatic: false,
  kinds: [{ kind: "toolpack", text: "tool pack" }],
  metrics: ["uses"],
  organs,
  waits: [],
  problems: [],
});

const pinned = organ("organ-pinned", {
  pinned: true,
  why_stays: { code: "ERR_PINNED", text: "it is pinned, so it stays" },
});
const working = organ("organ-working", {
  at_work: true,
  why_stays: { code: "ERR_IN_USE", text: "a run works with it now" },
});
const free = organ("organ-free");

describe("the plugins of the page", () => {
  it("answers the plugins of the terminal beside the list, and says why a pinned plugin stays", async () => {
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the site's organs answer, which the engine gives from the plugins file; the test sets each case's answer here.
        site: { organsView: async () => answered([pinned, free]) } as unknown as Site,
      },
    });
    const browser = await Browser.signIn(server, ALL);
    const page = await browser.read<{
      disabled: unknown[];
      plugins: SiteOrgansView;
    }>("/organs");
    expect(page.disabled).toEqual([]);
    expect(page.plugins.kind).toBe("answered");
    if (page.plugins.kind !== "answered") return;
    expect(page.plugins.organs.map(({ organ_id }) => organ_id)).toEqual([
      "organ-pinned",
      "organ-free",
    ]);
    expect(page.plugins.organs[0]?.why_stays).toEqual({
      code: "ERR_PINNED",
      text: "it is pinned, so it stays",
    });
    expect(page.plugins.organs[1]?.why_stays).toBeNull();
  });

  it("says why the plugins cannot be read when the engine is not there", async () => {
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the site's organs answer, which the engine gives from the plugins file; the test sets each case's answer here.
        site: {
          organsView: async () => ({ kind: "unavailable", reason: "the engine is not set up" }),
        } as unknown as Site,
      },
    });
    const browser = await Browser.signIn(server, ALL);
    const page = await browser.read<{ plugins: SiteOrgansView }>("/organs");
    expect(page.plugins).toEqual({ kind: "unavailable", reason: "the engine is not set up" });
  });
});

describe("an archive of a plugin", () => {
  it("refuses a plugin that is pinned, or that a run works with, with the code and the words, and the kernel is not asked", async () => {
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the site's organs answer, which the engine gives from the plugins file; the test sets each case's answer here.
        site: { organsView: async () => answered([pinned, working]) } as unknown as Site,
      },
    });
    const browser = await Browser.signIn(server, ALL);
    const kept = await browser.post("/organs/organ-pinned/archive", { command_id: "organ-keep-1" });
    expect([kept.status, codeOf(kept)]).toEqual([409, "ERR_PINNED"]);
    const busy = await browser.post("/organs/organ-working/archive", {
      command_id: "organ-keep-2",
    });
    expect([busy.status, codeOf(busy)]).toEqual([409, "ERR_IN_USE"]);
  });

  it("hands a plugin that can be put away to the kernel, which does not know it", async () => {
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the site's organs answer, which the engine gives from the plugins file; the test sets each case's answer here.
        site: { organsView: async () => answered([free]) } as unknown as Site,
      },
    });
    const browser = await Browser.signIn(server, ALL);
    const gone = await browser.post("/organs/organ-free/archive", { command_id: "organ-free-1" });
    expect([gone.status, codeOf(gone)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("is not done without the engine's view, and the answer says why", async () => {
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the site's organs answer, which the engine gives from the plugins file; the test sets each case's answer here.
        site: {
          organsView: async () => ({ kind: "unavailable", reason: "the engine is not set up" }),
        } as unknown as Site,
      },
    });
    const browser = await Browser.signIn(server, ALL);
    const none = await browser.post("/organs/organ-free/archive", { command_id: "organ-none-1" });
    expect([none.status, codeOf(none)]).toEqual([503, "ERR_UNAVAILABLE"]);
  });
});

describe("a restore of a plugin", () => {
  it("does not refuse a plugin that is pinned or at work: the kernel decides, as the terminal's restore does", async () => {
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the site's organs answer, which the engine gives from the plugins file; the test sets each case's answer here.
        site: { organsView: async () => answered([pinned, working]) } as unknown as Site,
      },
    });
    const browser = await Browser.signIn(server, ALL);
    // The kernel does not have these organs here, so it says they are not found: the page did not stop the restore.
    const kept = await browser.post("/organs/organ-pinned/restore", { command_id: "organ-back-1" });
    expect([kept.status, codeOf(kept)]).toEqual([404, "ERR_NOT_FOUND"]);
    const busy = await browser.post("/organs/organ-working/restore", {
      command_id: "organ-back-2",
    });
    expect([busy.status, codeOf(busy)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("does not refuse an archived plugin, which is what restore is for: the kernel decides", async () => {
    const archived = organ("organ-archived", {
      state: "archived",
      state_text: "archived",
      why_stays: { code: "ERR_ARCHIVED", text: "it is archived already" },
    });
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the site's organs answer, which the engine gives from the plugins file; the test sets each case's answer here.
        site: { organsView: async () => answered([archived]) } as unknown as Site,
      },
    });
    const browser = await Browser.signIn(server, ALL);
    const back = await browser.post("/organs/organ-archived/restore", {
      command_id: "organ-back-3",
    });
    // The kernel does not have this organ here, so it is not found: the check did not stop the restore.
    expect([back.status, codeOf(back)]).toEqual([404, "ERR_NOT_FOUND"]);
  });
});
