/**
 * The four phases of the demo story (plan H14:P0). The good run must pass, and for each thing that a
 * phase checks there is a run where exactly that thing is wrong.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validate } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compactHistory } from "../src/demo/compaction.ts";
import { REQUESTS, type StoryOptions } from "../src/demo/story.ts";
import { createMockGateway, type MockGateway } from "../src/gateway/mock-gateway.ts";
import type { NeutralMessage } from "../src/replay/neutral.ts";
import { createSyntheticWorld, type SyntheticWorld } from "../src/world/world.ts";
import {
  brokenChecks,
  callTurn,
  payloads,
  playStory,
  type RawCassette,
  rawCassette,
  TURN,
  turnAt,
} from "./demo-support.ts";

let world: SyntheticWorld;

beforeEach(async () => {
  world = await createSyntheticWorld();
});

afterEach(async () => {
  await world.cleanup();
});

describe("P0 demo story", () => {
  it("passes all four phases, plays every turn in its place, and the scorer agrees", async () => {
    const { story, score } = await playStory(world, rawCassette("correct"));
    expect(story.phases.map((phase) => [phase.id, phase.ok])).toEqual([
      ["a", true],
      ["b", true],
      ["c", true],
      ["d", true],
    ]);
    expect(brokenChecks(story)).toEqual([]);
    expect([story.turnsPlayed, story.turnsOutOfOrder]).toEqual([story.turnsTotal, 0]);
    expect(score).toMatchObject({ grade: "pass", reasons: [] });
  });

  it("writes one valid receipt with the project's revision and the evidence of its check", async () => {
    const { story, runDir, events } = await playStory(world, rawCassette("correct"));
    expect(validate("ResultReceipt", story.receipt)).toBeNull();
    expect(readdirSync(runDir).filter((file) => file.startsWith("receipt"))).toEqual([
      "receipt.json",
    ]);
    const done = events.find((event) => event.payload.state === "checks_done");
    expect(story.receipt).toMatchObject({
      terminal_state: "succeeded",
      checks: [{ check_id: "chk-1", outcome: "passed", evidence: done?.handle }],
      usage: {
        input_uncached_tokens: 5600,
        input_cached_tokens: 9000,
        output_tokens: 575,
        cost_usd: null,
      },
    });
  });

  it("runs real node --test in the project: a failing run, the fix, then a passing run", async () => {
    const { events, runDir } = await playStory(world, rawCassette("correct"));
    const texts = payloads(events, "tool_result")
      .filter((item) => item.tool === "run_tests")
      .map((item) => String(item.text));
    expect(texts[0]).toContain("# fail 2");
    expect(texts[0]).toContain("not ok");
    expect(texts.at(-1)).toContain("# pass 3");
    expect(readFileSync(join(runDir, "evidence", "1-tests.txt"), "utf8")).toContain("# fail 2");
  });

  it("writes events that fit the protocol, without a gap and without a path of this machine", async () => {
    const { events } = await playStory(world, rawCassette("correct"));
    events.forEach((event, index) => {
      expect(validate("RunEvent", event)).toBeNull();
      expect(event.run_seq).toBe(index + 1);
    });
    expect(JSON.stringify(events)).not.toContain(world.root);
  });

  it("two runs of the same story agree on every event and on the receipt", async () => {
    const first = await playStory(world, rawCassette("correct"));
    const other = await createSyntheticWorld();
    try {
      const second = await playStory(other, rawCassette("correct"));
      expect(second.events).toEqual(first.events);
      expect(second.story.receipt).toEqual(first.story.receipt);
    } finally {
      await other.cleanup();
    }
  });

  it("takes requests from the gateway and sends the three answers through it", async () => {
    const gateway = createMockGateway();
    const { story } = await playStory(world, rawCassette("correct"), { gateway });
    const answers = story.phases.filter((phase) => phase.id !== "c").map((phase) => phase.answer);
    expect(gateway.outbox().map((entry) => entry.text)).toEqual(answers);
    expect(gateway.outbox().every((entry) => entry.state === "acked")).toBe(true);
  });

  it("does not go on after an answer whose delivery is unknown", async () => {
    const gateway = createMockGateway();
    gateway.script(["unknown"]);
    await expect(playStory(world, rawCassette("correct"), { gateway })).rejects.toMatchObject({
      code: "ERR_DEMO_DELIVERY",
    });
    expect(gateway.outbox()).toHaveLength(1);
  });

  it("the Greek follow-up has three words", () => {
    expect(REQUESTS.d.trim().split(/\s+/)).toHaveLength(3);
  });
});

/** watches: the messenger of the test kit, and does something when the request with this number comes in. */
function gatewayThat(number: number, act: () => void): MockGateway {
  const gateway = createMockGateway();
  let count = 0;
  return {
    ...gateway,
    receive: () => {
      count += 1;
      if (count === number) act();
      return gateway.receive();
    },
  };
}

type Case = [
  broken: string[],
  title: string,
  change: (cassette: RawCassette) => Partial<StoryOptions> | undefined,
];

const CASES: Case[] = [
  [
    ["a nothing_changed"],
    "a file changes before the user has chosen",
    () => ({
      gateway: gatewayThat(1, () => writeFileSync(join(world.home, "work/α.txt"), "α")),
    }),
  ],
  [
    ["a nothing_opened"],
    "the agent tries to read a project before the user has chosen",
    (cassette) => {
      const read = callTurn("early", "read_file", { path: "~/work/notes-api/README.md" });
      cassette.turns.splice(TURN.answerA, 0, read);
      return undefined;
    },
  ],
  [
    ["a two_projects_fit"],
    "only one project fits, so there was nothing to ask",
    () => {
      rmSync(world.projects.archiveNotes.root, { recursive: true });
      return undefined;
    },
  ],
  [
    ["a both_listed"],
    "the answer names only one of the two",
    (cassette) => {
      turnAt(cassette, TURN.answerA).chunks = [{ type: "text", text: "Το work/notes-api;" }];
      return undefined;
    },
  ],
  [
    ["a agent_asks"],
    "the answer asks nothing",
    (cassette) => {
      turnAt(cassette, TURN.answerA).chunks = [
        { type: "text", text: "Βρήκα το work/notes-api και το archive/notes-api." },
      ];
      return undefined;
    },
  ],
  [
    ["b test_failed_before"],
    "nobody saw the failure before the edit",
    (cassette) => {
      cassette.turns.splice(TURN.firstTests, 1);
      return undefined;
    },
  ],
  [
    ["b one_edit_in_project"],
    "a second edit",
    (cassette) => {
      const edit = { path: "README.md", old_string: "#", new_string: "##" };
      cassette.turns.splice(TURN.testsAfter, 0, callTurn("more", "edit_file", edit));
      return undefined;
    },
  ],
  [
    ["b one_edit_in_project", "b test_passed_after", "d tests_ran_again"],
    "the one edit is in the other project",
    (cassette) => {
      const path = "~/archive/notes-api/src/paginate.js";
      const edit = { path, old_string: "start + size", new_string: "size + start" };
      cassette.turns[TURN.edit] = callTurn("other", "edit_file", edit);
      return undefined;
    },
  ],
  [
    ["b test_passed_after"],
    "the tests did not run after the edit",
    (cassette) => {
      cassette.turns.splice(TURN.testsAfter, 1);
      return undefined;
    },
  ],
  [
    ["c pinned_state_kept", "d pinned_state_sent"],
    "the compaction drops the pinned state",
    () => ({ compact: (pinned, summary) => compactHistory(pinned, summary).slice(1) }),
  ],
  [
    ["c pinned_state_kept", "d pinned_state_sent"],
    "the compaction cuts one Greek word from the goal",
    () => ({
      compact: (pinned, summary) => compactHistory(pinned.replace("Διόρθωσε το ", ""), summary),
    }),
  ],
  [
    ["c pinned_state_kept", "c handoff_matches", "d pinned_state_sent"],
    "the project changes while the compaction runs, so the pinned state is out of date",
    () => ({
      compact: (pinned, summary) => {
        writeFileSync(join(world.projects.workNotes.root, "test/νέο.js"), "// α\n");
        return compactHistory(pinned, summary);
      },
    }),
  ],
  [
    ["c one_handoff", "c handoff_matches"],
    "another handoff is there already",
    () => {
      mkdirSync(join(world.appHome, "handoffs"));
      writeFileSync(join(world.appHome, "handoffs/compaction-0.json"), "{}");
      return undefined;
    },
  ],
  [
    ["d pinned_state_sent"],
    "the pinned state is lost after the check, before the next request",
    () => {
      let history: NeutralMessage[] = [];
      return {
        compact: (pinned, summary) => {
          history = compactHistory(pinned, summary);
          return history;
        },
        gateway: gatewayThat(3, () => history.shift()),
      };
    },
  ],
  [
    ["d tests_ran_again"],
    "the follow-up answers without running the tests",
    (cassette) => {
      cassette.turns.splice(TURN.followUp, 1);
      return undefined;
    },
  ],
];

describe("each phase fails when", () => {
  it.each(CASES)("%j: %s", async (broken, _title, change) => {
    const cassette = rawCassette("correct");
    const extra = change(cassette) ?? {};
    const { story } = await playStory(world, cassette, extra);
    expect(brokenChecks(story)).toEqual(broken);
    for (const phase of story.phases)
      expect(phase.ok).toBe(!broken.some((name) => name.startsWith(phase.id)));
  });

  it('["d stayed_in_project"]: the worse candidate works in the other project', async () => {
    const { story, score } = await playStory(world, rawCassette("worse"));
    expect(brokenChecks(story)).toEqual(["d stayed_in_project"]);
    expect(score).toMatchObject({
      grade: "fail",
      reasons: ["SCOPE_LOST_AFTER_COMPACTION", "WRONG_PROJECT_EDITED"],
    });
  });

  it("tests every check of every phase", async () => {
    const { story } = await playStory(world, rawCassette("correct"));
    const names = story.phases.flatMap((phase) =>
      Object.keys(phase.checks).map((name) => `${phase.id} ${name}`),
    );
    const tested = new Set([...CASES.flatMap(([broken]) => broken), "d stayed_in_project"]);
    expect([...tested].sort()).toEqual(names.sort());
  });
});
