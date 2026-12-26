/** What the support bundle of `doctor --bundle` holds (plan §15, R23). Only the builder is run here, on planted facts in Greek and Latin
 * letters: a name, a mail address, a phone number, a model, a credential, a path of a person. None of them may be in the bundle. */
import { describe, expect, it } from "vitest";
import { bundleOf, type Facts, type RunFact } from "../src/doctor/bundle.ts";

const NAME = "Γιάννης Παπαδόπουλος";
const MAIL = "giannis.papadopoulos@example.com";
const PHONE = "+30 210 0000000";
const MODEL = "Γιάννη-μοντέλο/giannis-model";
const KEY = `sk-ant-${"x".repeat(24)}`;
const HOST = "Παπαδόπουλος-MacBook";
const PLANTED = [NAME, MAIL, PHONE, MODEL, KEY, HOST, "giannis.p", "Γιάννης", "Παπαδόπουλος"];

const failed: RunFact = {
  state: "budget_exhausted",
  state_reason: "turn_limit",
  created_at: "2026-12-25T10:00:00Z",
  updated_at: "2026-12-25T10:00:02Z",
  goal: `Γράψε στον ${NAME}, ${MAIL}, ${PHONE}`,
};

function facts(over: Partial<Facts> = {}): Facts {
  return {
    version: "0.1.0",
    node: "v22.0.0",
    platform: "darwin",
    arch: "arm64",
    release: "25.6.0",
    cpus: 8,
    memoryGb: 16,
    home: "/Users/alice",
    appHome: "/Users/alice/Library/Application Support/Harness",
    checks: [
      {
        id: "models",
        name: "Models",
        state: "limited",
        says: `${MODEL} is used, a server answers on port 1234 for ${MAIL} ${PHONE}`,
        key: "models.none_chosen",
        next: `harness models use ${KEY}`,
        next_key: "models.none_chosen.next",
      },
    ],
    models: {
      default: MODEL,
      providers: [
        {
          id: NAME,
          dialect: "openai",
          base_url: "http://giannis.example.com:1234",
          secret: "giannis-key",
          models: [],
        },
      ],
      routing: null,
      ask_ports: [1234],
    },
    runs: [failed, { ...failed, state: "succeeded", state_reason: null, goal: NAME }],
    personal: ["giannis.p", HOST, "Γιάννης", "Παπαδόπουλος"],
    ...over,
  };
}

describe("the content of the support bundle", () => {
  it("has its sections and none of the planted names, mail addresses, phone numbers, models, keys or words of a person", () => {
    const { text, redactions } = bundleOf(facts());
    const content = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(content)).toEqual([
      "versions",
      "system",
      "app_folder",
      "checks",
      "settings",
      "failed_runs",
    ]);
    for (const planted of PLANTED) {
      expect(text, planted).not.toContain(planted);
      expect(JSON.stringify(redactions), planted).not.toContain(planted);
    }
  });

  it("keeps of a failed run its code, its times and its seconds, and not its goal", () => {
    const { text } = bundleOf(facts());
    const content = JSON.parse(text) as { failed_runs: unknown[] };
    expect(content.failed_runs).toEqual([
      {
        state: "budget_exhausted",
        reason: "turn_limit",
        created_at: "2026-12-25T10:00:00Z",
        updated_at: "2026-12-25T10:00:02Z",
        seconds: 2,
      },
    ]);
  });

  it("holds the ten newest failed runs when there are eleven: the list of the kernel begins with the newest", () => {
    // As `run.list` gives them: number 11 is the newest and stands first.
    const runs = Array.from({ length: 11 }, (_, at): RunFact => {
      const day = String(11 - at).padStart(2, "0");
      const at_utc = `2026-12-${day}T10:00:00.000Z`;
      return { ...failed, created_at: at_utc, updated_at: at_utc };
    });
    const { text } = bundleOf(facts({ runs }));
    const { failed_runs } = JSON.parse(text) as { failed_runs: { created_at: string }[] };
    expect(failed_runs.map(({ created_at }) => created_at.slice(8, 10))).toEqual([
      ...["11", "10", "09", "08", "07", "06", "05", "04", "03", "02"],
    ]);
  });

  it("shows the app folder as ~/… below the home folder, and says so for a folder outside of it", () => {
    const below = JSON.parse(bundleOf(facts()).text) as { app_folder: string };
    expect(below.app_folder).toBe("~/…");
    const outside = JSON.parse(bundleOf(facts({ appHome: "/Volumes/Δεδομένα/Harness" })).text) as {
      app_folder: string;
    };
    expect(outside.app_folder).toBe("a folder outside of the home");
  });

  it("says what it left out, with the number of each, and never the words themselves", () => {
    const { redactions } = bundleOf(facts());
    const goals = redactions.find(({ what }) => what.startsWith("goals of"));
    expect(goals?.count).toBe(2);
    expect(redactions.find(({ what }) => what.startsWith("values of the settings"))?.count).toBe(2);
    expect(redactions.find(({ what }) => what.startsWith("sentences of the checks"))?.count).toBe(
      1,
    );
  });

  it("has no reason that is a text, whether a tool, a file with a Greek name or a person stands in it, and counts them", () => {
    // A Mac gives the accents of a file name in pieces.
    const file = "Μισθός Παπαδόπουλου.xlsx";
    const reasons = [
      `το εργαλείο ${NAME} δεν άνοιξε το /Users/alice/Έγγραφα/${file}`,
      file.normalize("NFD"),
      `mcp__giannis__send ${MAIL}`,
      "Read/etc/hosts",
    ];
    const runs = reasons.map((state_reason): RunFact => ({ ...failed, state_reason }));
    const { text, redactions } = bundleOf(facts({ runs }));
    const { failed_runs } = JSON.parse(text) as { failed_runs: { reason: unknown }[] };
    expect(failed_runs.map(({ reason }) => reason)).toEqual([null, null, null, null]);
    for (const planted of [...PLANTED, "Μισθός", "alice", "mcp__", "hosts"]) {
      expect(text.normalize("NFC"), planted).not.toContain(planted);
      expect(JSON.stringify(redactions).normalize("NFC"), planted).not.toContain(planted);
    }
    expect(redactions.find(({ what }) => what.startsWith("reasons of"))?.count).toBe(4);
  });

  it("takes a credential, the home folder and a name out of a text, and says how often it did", () => {
    const { text, redactions } = bundleOf(facts({ version: `0.1.0 ${KEY}`, node: `v22 ${HOST}` }));
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(HOST);
    expect(redactions.find(({ what }) => what.startsWith("credential"))?.count).toBe(1);
    expect(redactions.find(({ what }) => what.startsWith("names of the person"))?.count).toBe(1);
  });
});
