/**
 * The words of the history (plan H13): what was said in a conversation is found without its accents, and each hit names the
 * conversation, the turn and the passage. A hit of another project is not shown. The kernel is real; the entry is written by the kernel's own call.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { Browser } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

interface Hit {
  readonly entry_id: string;
  readonly project_id: string;
  readonly turn_index: number;
  readonly passage: string;
}

describe("the words of the history", () => {
  it("finds Greek words without their accents, and names the turn and the passage of each hit", async () => {
    const { session_id } = await lab.at.system.call("ledger.session_create", {
      surface: "studio",
      mode: "ask",
      model_profile: "replay",
      project_id: "demo",
    });
    await lab.at.system.call("ledger.append_entry", {
      entry_id: "entry-words-1",
      session_id,
      turn_index: 1,
      role: "assistant",
      body: "Ξανάγραψα την περιγραφή του έργου.",
      command_id: "cmd-words-1",
    });
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const found = await browser.read<{ items: Hit[] }>(
      `/sessions/search?q=${encodeURIComponent("ξαναγραψα την περιγραφη")}&project_id=demo&limit=5`,
    );
    expect(found.items.map((hit) => hit.entry_id)).toEqual(["entry-words-1"]);
    expect(found.items[0]).toMatchObject({ project_id: "demo", turn_index: 1 });
    expect(found.items[0]?.passage).toContain("Ξανάγραψα την περιγραφή");
  });

  it("shows nothing of a project that the session may not see, though the words are there", async () => {
    const server = await lab.serve();
    const elsewhere = await Browser.signIn(server, { projects: new Set(["elsewhere"]) });
    const hidden = await elsewhere.read<{ items: Hit[] }>(
      `/sessions/search?q=${encodeURIComponent("ξαναγραψα")}&project_id=demo&limit=5`,
    );
    expect(hidden.items).toEqual([]);
  });
});
