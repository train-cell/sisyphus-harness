/** A run that waits for its turn at a model of this computer, as every surface says it: once in words, and as long as it waits as what it does. */
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { JsonValue } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import type { Language } from "../src/history/language.ts";
import { Output } from "../src/output.ts";
import { EventLines } from "../src/show/events.ts";
import { plainLook } from "../src/show/look.ts";
import { View } from "../src/tui/view.ts";
import { told } from "./tui/support/events.ts";

// Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
const TIMELINE = "../../../apps/web/src/run/timeline.ts";

type Payload = { readonly [name: string]: JsonValue };
const waits = { phase: "waits_for_turn" };
const comes = { phase: "has_turn", waited_ms: 61_000 };
const holds = { phase: "waits_for_turn", loaded: ["chat:30b"] };
const putsOut = { phase: "puts_out", model: "here/night:4b", loaded: ["chat:30b"] };
const unknown = { phase: "loaded_unknown", model: "here/night:4b" };
const ofAgent = { ...waits, below: "run-2", asked_by: "τα κείμενα" };

async function printed(language: Language, ...payloads: Payload[]): Promise<string[]> {
  const out = new PassThrough();
  let all = "";
  out.on("data", (piece: Buffer) => {
    all += piece.toString("utf8");
  });
  const look = plainLook(120, language);
  const lines = new EventLines(new Output("human", out, new PassThrough()), look, false);
  const events = told();
  for (const payload of payloads) lines.show(events("status", payload));
  await nextTurn();
  return all.trimEnd().split("\n");
}

describe("a run that waits for its turn at the model", () => {
  it("says it once in a terminal, and each agent of it once more with its name", async () => {
    expect(await printed("en", waits, comes, waits, comes, ofAgent, ofAgent)).toEqual([
      "· another task asks this model now, so this one waits for its turn",
      "· τα κείμενα: another task asks this model now, so this one waits for its turn",
    ]);
    expect(await printed("el", waits)).toEqual([
      "· άλλη εργασία ρωτά τώρα αυτό το μοντέλο, οπότε αυτή περιμένει τη σειρά της",
    ]);
  });

  it("is seen in the interface as long as it waits, and not when only an agent of it does", () => {
    const view = new View(() => 0);
    const begins = { goal: "φτιάξε το", contextWindow: 10_000 };
    view.begins({ runId: "run-1", ...begins });
    const events = told();
    const now = (payload: Payload) => {
      view.show(events("status", payload));
      return view.activity;
    };
    expect(now({ phase: "request", turn: 1 })).toBe("waits for the model");
    expect(now(ofAgent)).toBe("waits for the model");
    expect(now(waits)).toBe("waits for its turn at the model");
    expect(now(comes)).toBe("waits for the model");
    expect(now({ phase: "answer", turn: 1, calls: 0 })).toBe("works");
    expect(now(comes)).toBe("works");
    expect(now({ phase: "request", turn: 2 })).toBe("waits for the model");
    expect(now(waits)).toBe("waits for its turn at the model");
    const words = () => view.blocks.filter(({ kind }) => kind === "note").length;
    expect(words()).toBe(2);
    // The next task of the conversation says it again.
    view.begins({ runId: "run-2", ...begins });
    now(waits);
    expect(words()).toBe(3);
  });

  it("is seen on the page of the run too", async () => {
    const { NOTHING, reduce } = (await import(TIMELINE)) as {
      NOTHING: Read;
      reduce(before: Read, batch: readonly object[]): Read;
    };
    interface Read {
      readonly items: readonly { readonly remark?: string }[];
      readonly doing: { readonly what: string };
    }
    const events = told();
    const pageOf = (...payloads: Payload[]) => {
      const batch = payloads.map((one) => ({ type: "event", event: events("status", one) }));
      const { items, doing } = reduce(NOTHING, batch);
      return [items.map(({ remark }) => remark), doing.what];
    };
    const request = { phase: "request", turn: 1 };
    expect(pageOf(request, waits)).toEqual([["queues"], "queues"]);
    expect(pageOf(request, waits, comes)).toEqual([["queues"], "thinks"]);
    expect(pageOf(request, waits, comes, request, waits)).toEqual([["queues"], "queues"]);
    // Another model that is in memory has words of its own, and its name stands below them.
    const batch = [putsOut, holds, holds, unknown].map((one) => ({
      ...{ type: "event", event: events("status", one) },
    }));
    expect(reduce(NOTHING, batch).items).toMatchObject([
      { remark: "puts_out", detail: "chat:30b" },
      { remark: "holds_back", detail: "chat:30b" },
      { remark: "loaded_unknown", detail: "" },
    ]);
    // The row of the agent says it.
    expect(pageOf(request, ofAgent)).toEqual([[], "thinks"]);
    expect(pageOf(comes)).toEqual([[], "nothing"]);
  });

  it("tells another model in the memory of the server in other words, each of them once", async () => {
    expect(await printed("en", putsOut, putsOut, waits, holds, comes, holds, unknown)).toEqual([
      expect.stringMatching(/^· here\/night:4b is not in memory yet, /u),
      "· another task asks this model now, so this one waits for its turn",
      expect.stringMatching(/^· chat:30b is in the memory of the model server, /u),
      expect.stringMatching(/^· the server of here\/night:4b does not say /u),
    ]);
    const view = new View(() => 0);
    view.begins({ runId: "run-1", goal: "φτιάξε το", contextWindow: 10_000 });
    const events = told();
    const now = (payload: Payload) => {
      view.show(events("status", payload));
      return view.activity;
    };
    expect(now({ phase: "request", turn: 1 })).toBe("waits for the model");
    expect(now(putsOut)).toBe("waits for the model");
    expect(now(holds)).toBe("waits for its turn at the model");
    expect(now(comes)).toBe("waits for the model");
    expect(view.blocks.filter(({ kind }) => kind === "note")).toHaveLength(2);
  });
});
