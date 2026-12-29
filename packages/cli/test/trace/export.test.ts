/**
 * `trace export` (plan §15, decision D72), with the real program, the real kernel, real runs and a collector of the test on this computer.
 * What a collector can do wrong is tested with the kernel (crates/harness-kernel/tests/trace_export_answers.rs); here stands what a person
 * sees of it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { shortId } from "../../src/runs.ts";
import { type Collector, notOfProto, openCollector, TAKEN } from "../support/collector.ts";
import type { Around, Said } from "../support/terminal.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import { lastSpans } from "./spans.ts";

const GREEK_MARK = "ΜΑΡΚΑ-ΕΛ-7719";
const ENGLISH_MARK = "MARK-EN-7720";

let shop: Workshop;
let collector: Collector;

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([
    writes(`${GREEK_MARK}.txt`, `κείμενο ${ENGLISH_MARK}\n`),
    bash(`echo ${ENGLISH_MARK}`, "c2"),
    says(text(`Έτοιμο: ${GREEK_MARK}.`)),
  ]);
  collector = await openCollector();
  sendTo(collector.url);
  // The whole run works with the address set.
  const done = await shop.cli(["run", `Γράψε το ${GREEK_MARK} και ${ENGLISH_MARK}`]);
  // Nobody says yes to its file, so somebody is needed (D219). The trace is there all the same.
  expect(done.exit, done.err).toBe(3);
  alone = collector.connections();
});
beforeEach(() => {
  collector.taken.length = 0;
  collector.answers = TAKEN;
  sendTo(collector.url);
});
afterAll(async () => {
  await collector.close();
  await closeReplays();
  await shop.close();
});

/** The connections that the run made by itself. */
let alone = -1;

const file = () => join(shop.at.home, "config", "telemetry.json");
const set = (value: unknown) => writeFileSync(file(), JSON.stringify(value), { mode: 0o600 });
const sendTo = (url: string) => set({ otlp: { url } });

const greek = () => ({ ...shop.env, LC_ALL: "el_GR.UTF-8" });
const EXPORT = ["trace", "export", "last"];
/** Somebody at a terminal who answers the question. */
const answered = (line: string, more: Around = {}): Promise<Said> =>
  shop.cli(EXPORT, { isTerminal: true, replies: [["[y/N]", line]], ...more });

describe("the export of a run", () => {
  it("makes no connection by itself, however long a run works", () => {
    expect(alone).toBe(0);
  });

  it("shows where it goes, how much and what stays, and sends once after a yes", async () => {
    const before = collector.connections();
    const said = await answered("y");
    expect(said.exit, said.err).toBe(0);
    const spans = await lastSpans(shop);
    expect(spans.length).toBeGreaterThan(5);
    const question = said.err.slice(0, said.err.indexOf("[y/N]"));
    // Which run it is, and the whole address: "last" can be another run than the one that the person has in mind.
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    expect(question).toMatch(
      new RegExp(`Run +${shortId(runs[0] ?? { run_id: "none" })}, 20[0-9-]+ `),
    );
    expect(question).toContain(`${collector.host}/v1/traces (this computer)`);
    expect(question).toMatch(new RegExp(`Steps +${spans.length}, in 1 request`));
    for (const name of ["ttft_ms", "exit_code", "origin_id", "language_mix"])
      expect([name, question.includes(name)]).toEqual([name, name !== "language_mix"]);
    expect(question).toMatch(/Stays here +0 steps, [1-9][0-9]* attributes, 0 events/);
    expect(said.out).toBe(`Sent: ${collector.host} took ${spans.length} steps.\n`);
    expect(collector.connections() - before).toBe(1);

    const [taken] = collector.taken;
    expect(taken?.line).toBe("POST /v1/traces");
    expect(taken?.headers["content-type"]).toBe("application/json");
    const body: unknown = JSON.parse(taken?.body ?? "");
    expect(notOfProto(body)).toEqual([]);
    const own = ofBody(body);
    expect(own.map(({ name }) => name)).toEqual(spans.map(({ name }) => name));
    // The tree is the one of the record: every parent is there.
    const ids = new Set(own.map(({ spanId }) => spanId));
    expect(ids.size).toBe(spans.length);
    expect(own.filter(({ parentSpanId }) => parentSpanId !== undefined).length).toBe(
      spans.filter(({ parent_span_id }) => parent_span_id !== null).length,
    );
    for (const { parentSpanId } of own)
      if (parentSpanId !== undefined) expect(ids).toContain(parentSpanId);
  });

  it("holds no word of the person, no path, no name and no ID as it stands in the record", async () => {
    const said = await shop.cli([...EXPORT, "--dry-run"]);
    const spans = await lastSpans(shop);
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const words = [
      ...[GREEK_MARK, ENGLISH_MARK, "Έτοιμο", "replay-model", "replay", "bash", "el="],
      ...[shop.root, shop.at.home, process.env.USER ?? "nobody at all", runs[0]?.run_id ?? ""],
      ...[runs[0]?.session_id ?? "", runs[0]?.project_id ?? ""],
      ...spans.map(({ span_id }) => span_id),
      ...spans.flatMap(({ attributes }) =>
        ["model_id", "provider_id", "project_id", "prefix_sha256", "tool_name", "profile_id"]
          .map((name) => attributes[name])
          // `write` is also a class of tools, and the class goes, as `scope`.
          .filter((value): value is string => typeof value === "string" && value !== "write"),
      ),
    ];
    for (const word of words) {
      expect(word).not.toBe("");
      expect([word, said.out.includes(word)]).toEqual([word, false]);
    }
    expect(said.out).toContain('{"key":"scope","value":{"stringValue":"write"}}');
    expect(said.out).not.toContain("tool_name");
  });

  it("--dry-run writes exactly the bytes that a yes sends, and sends nothing", async () => {
    const before = collector.connections();
    const dry = await shop.cli([...EXPORT, "--dry-run"]);
    expect(dry.exit).toBe(0);
    expect(dry.err).toContain(collector.host);
    expect(dry.err).not.toContain("[y/N]");
    expect(collector.connections()).toBe(before);
    expect((await answered("y")).exit).toBe(0);
    expect(collector.taken.map(({ body }) => body)).toEqual([dry.out]);
    const json = (await shop.cli([...EXPORT, "--dry-run", "--json"])).json();
    expect(json).toMatchObject({ host: collector.host, bodies: [dry.out] });
  });

  it("sends nothing without a yes of a person at the terminal", async () => {
    const before = collector.connections();
    for (const line of ["n", "", "no", "yesterday", "όχι"]) {
      const said = await answered(line);
      expect([line, said.exit]).toEqual([line, 3]);
      expect(said.err).toContain("Nothing was sent.");
    }
    // The input ends, a pipe says yes, and a check that nobody watches.
    for (const around of [
      { isTerminal: true, input: "" },
      { input: "y\n" },
      { isTerminal: true, input: "y\n", env: { ...shop.env, CI: "1" } },
    ]) {
      const said = await shop.cli(EXPORT, around);
      expect(said.exit).toBe(3);
      // Without a terminal nobody is asked at all, so nothing that comes can be taken for an answer.
      if ("isTerminal" in around && !("env" in around)) expect(said.err).toContain("[y/N]");
      else {
        expect(said.err).not.toContain("[y/N]");
        expect(said.err).toContain("Only a person at a terminal");
      }
    }
    for (const word of ["--yes", "-y", "--force"]) {
      const said = await shop.cli([...EXPORT, word], { isTerminal: true });
      expect([word, said.exit]).toEqual([word, 2]);
    }
    const typed = new AbortController();
    const reply = () => {
      typed.abort();
      return "";
    };
    const stopped = await shop.cli(EXPORT, {
      isTerminal: true,
      interrupted: typed.signal,
      replies: [["[y/N]", reply]],
    });
    expect(stopped.exit).toBe(130);
    expect(collector.connections()).toBe(before);
  });

  it("asks and answers in Greek", async () => {
    const said = await answered("ναι", { env: greek() });
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toMatch(/Προς +127\.0\.0\.1:[0-9]+\/v1\/traces \(αυτός ο υπολογιστής\)/);
    expect(said.err).toMatch(/Μένουν εδώ +0 βήματα, [0-9]+ στοιχεία, 0 συμβάντα/);
    expect(said.err).toContain("Να σταλούν τώρα, μία φορά;");
    expect(said.out).toMatch(/^Στάλθηκε: ο 127\.0\.0\.1:[0-9]+ πήρε [0-9]+ βήματα\.\n$/);
  });

  it("says as JSON what became of it", async () => {
    const said = await shop.cli([...EXPORT, "--json"], {
      isTerminal: true,
      replies: [["[y/N]", "y"]],
    });
    expect(said.json()).toMatchObject({ outcome: "taken", http_status: 200, reason: null });
  });
});

describe("a collector that wants a key", () => {
  const KEY = ["otel", "K7".repeat(9)].join("-");
  const withKey = (more: object) => set({ otlp: { url: collector.url, ...more } });

  it("gets the stored one after a question that names it, and nobody sees its value", async () => {
    expect((await shop.cli(["key", "set", "my-collector"], { input: `${KEY}\n` })).exit).toBe(0);
    withKey({ key: "my-collector", header: "x-honeycomb-team" });
    const said = await answered("y");
    expect(said.exit, said.err).toBe(0);
    const question = said.err.slice(0, said.err.indexOf("[y/N]"));
    expect(question).toMatch(/Key +my-collector, in the header x-honeycomb-team/);
    expect(collector.taken[0]?.headers["x-honeycomb-team"]).toBe(KEY);
    expect(said.screen).not.toContain(KEY);

    withKey({ key: "my-collector" });
    const inGreek = await answered("ναι", { env: greek() });
    expect(inGreek.err).toMatch(/Κλειδί +my-collector, στην κεφαλίδα authorization/);
    expect(collector.taken[1]?.headers.authorization).toBe(`Bearer ${KEY}`);
    const dry = await shop.cli([...EXPORT, "--dry-run", "--json"]);
    expect(dry.json()).toMatchObject({ key_name: "my-collector", key_header: "authorization" });
    expect(dry.screen).not.toContain(KEY);
  });

  it("is not asked when the key cannot go, and the person hears what to do", async () => {
    const before = collector.connections();
    for (const [more, en, el] of [
      [{ key: KEY.toLowerCase() }, "key set NAME", "key set NAME"],
      [{ key: "No Name!" }, "never the key itself", "ποτέ το ίδιο το κλειδί"],
      [{ key: "my-collector", header: "host" }, "small letters", "μικρά γράμματα"],
      [{ header: "x-api-key" }, "small letters", "μικρά γράμματα"],
    ] as const) {
      withKey(more);
      for (const [env, words] of [[shop.env, en] as const, [greek(), el] as const]) {
        const said = await answered("y", { env });
        expect([words, said.exit]).toEqual([words, 2]);
        expect(said.err).toContain(words);
        expect(said.screen).not.toContain(KEY.toLowerCase());
        expect(said.screen).not.toMatch(/\[y\/N\]|undefined/);
      }
    }
    expect(collector.connections()).toBe(before);
  });
});

describe("a collector that does not take it", () => {
  const SAID = "collector-said-this";
  /** The end of the command in both languages. */
  const both = async (): Promise<readonly [Said, Said]> => {
    const seen = [await answered("y"), await answered("ν", { env: greek() })] as const;
    for (const said of seen) {
      expect(said.screen).not.toContain(SAID);
      expect(said.screen).not.toContain("undefined");
    }
    expect(collector.taken).toHaveLength(2);
    return seen;
  };

  it("says no: its number is said, and none of its words", async () => {
    collector.answers = (answer) => {
      answer.writeHead(429, { "retry-after": "0" }).end(SAID);
    };
    const [en, el] = await both();
    expect([en.exit, el.exit]).toEqual([6, 6]);
    expect(en.out).toBe(`${collector.host} did not take it: it answered 429.\n`);
    expect(el.out).toBe(`Ο ${collector.host} δεν το πήρε: απάντησε 429.\n`);
  });

  it("sends us elsewhere: nobody goes there", async () => {
    const other = await openCollector();
    try {
      collector.answers = (answer) => {
        answer.writeHead(307, { location: other.url }).end(SAID);
      };
      const [en, el] = await both();
      expect([en.exit, el.exit]).toEqual([6, 6]);
      expect(en.out).toContain("answered 307");
      expect(el.out).toContain("Δεν την ακολουθήσαμε");
      expect(other.connections()).toBe(0);
    } finally {
      await other.close();
    }
  });

  it("dies in the middle: nobody can say what it took", async () => {
    collector.answers = (answer) => {
      answer.socket?.destroy();
    };
    const [en, el] = await both();
    expect([en.exit, el.exit]).toEqual([7, 7]);
    expect(en.out).toContain("Nobody can say whether it was taken");
    expect(el.out).toContain("Κανείς δεν μπορεί να πει αν το πήρε");
  });

  it("takes only a part: the rest is said, and that is no success", async () => {
    collector.answers = (answer) => {
      const partialSuccess = { rejectedSpans: "2", errorMessage: SAID };
      answer.writeHead(200).end(JSON.stringify({ partialSuccess }));
    };
    const [en, el] = await both();
    expect([en.exit, el.exit]).toEqual([1, 1]);
    expect(en.out).toContain("did not take 2");
    expect(el.out).toContain("δεν πήρε 2");
  });

  it("is not there: nothing was sent", async () => {
    // No system gives this port away, and another test can take one that was free a moment ago.
    sendTo("http://127.0.0.1:9/v1/traces");
    const [en, el] = [await answered("y"), await answered("y", { env: greek() })];
    expect([en.exit, el.exit]).toEqual([6, 6]);
    expect(en.out).toBe("No connection to 127.0.0.1:9. Nothing was sent.\n");
    expect(el.out).toBe("Δεν υπάρχει σύνδεση με τον 127.0.0.1:9. Δεν στάλθηκε τίποτα.\n");
  });

  it("hangs, and the person presses Ctrl-C: the kernel lets it go, and nothing follows", async () => {
    const typed = new AbortController();
    const gone = new Promise<void>((done) => {
      collector.answers = (answer) => {
        answer.on("close", done);
        typed.abort();
      };
    });
    const said = await answered("y", { interrupted: typed.signal });
    expect(said.exit).toBe(130);
    expect(said.err).toContain("may have got a part");
    await gone;
    expect(collector.taken).toHaveLength(1);
  });
});

describe("a very long run", () => {
  it("goes whole, also when it is more than one answer of the kernel can hold", async () => {
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const trace_id = runs[0]?.run_id ?? "";
    const own = (await lastSpans(shop)).length;
    const names = ["after", "appended", "before", "cached", "completion", "history", "predicted"];
    const more = ["prompt", "skill_catalog", "system", "total"].concat(names);
    const attributes = Object.fromEntries([
      ...more.map((name) => [`${name}_tokens`, 1_234_567_890_123]),
      ...["compressed_bytes", "output_bytes", "duration_ms", "exit_code", "hits", "latency_ms"].map(
        (name) => [name, 1_234_567_890_123],
      ),
    ]);
    for (let index = 0; index < 3_500; index += 1)
      await shop.at.system.call("ledger.write_span", {
        ...{ trace_id, name: "harness.tool.exec", status: "OK", events: [], attributes },
        ...{ start_ns: 10_000_000_000 + index, end_ns: 10_000_000_001 + index },
      });
    const dry = await shop.cli([...EXPORT, "--dry-run"]);
    expect(dry.exit, dry.err).toBe(0);
    expect(dry.out.length).toBeGreaterThan(4 << 20);
    const said = await answered("y");
    expect(said.exit, said.err).toBe(0);
    expect(collector.taken.map(({ body }) => body).join("\n")).toBe(dry.out);
    const sent = collector.taken.map(({ body }) => ofBody(JSON.parse(body)).length);
    expect(sent.slice(0, -1).every((count) => count === 500)).toBe(true);
    expect(sent.reduce((sum, count) => sum + count, 0)).toBe(own + 3_500);
  });

  it("does not say that nothing was sent when a part had gone and the collector took none of it", async () => {
    for (const [env, sentence] of [
      [shop.env, "Before that 500 steps had gone: taken 0, not taken 500."],
      [greek(), "Πριν από αυτό είχαν φύγει 500 βήματα: πήρε 0 και δεν πήρε 500."],
    ] as const) {
      const leaving = await openCollector();
      try {
        leaving.answers = (answer) => {
          leaving.leaves();
          const partialSuccess = { rejectedSpans: "500" };
          answer.writeHead(200).end(JSON.stringify({ partialSuccess }));
        };
        sendTo(leaving.url);
        const said = await answered("y", { env });
        expect(leaving.taken).toHaveLength(1);
        expect(said.exit).toBe(6);
        expect(said.out).toContain(sentence);
        expect(said.screen).not.toMatch(/Nothing was sent|Δεν στάλθηκε τίποτα/);
      } finally {
        await leaving.close();
      }
    }
  });
});

describe("without an address that counts", () => {
  const ends = async (): Promise<readonly [Said, Said]> => [
    await answered("y"),
    await answered("y", { env: greek() }),
  ];

  it("a fresh home: no question, no file and no packet", async () => {
    const fresh = join(shop.at.home, "..", "fresh");
    mkdirSync(fresh);
    const env = { ...shop.env, HOME: fresh, APP_HOME: join(fresh, "home") };
    for (const words of [EXPORT, [...EXPORT, "--dry-run"]]) {
      const said = await shop.cli(words, { isTerminal: true, env, input: "y\n" });
      expect(said.exit).toBe(2);
      expect(said.screen).not.toContain("[y/N]");
      expect(said.err).toContain("No collector is set");
    }
    expect(existsSync(join(fresh, "home"))).toBe(false);
    expect(readdirSync(fresh)).toEqual([]);
  });

  it("a home without the file: no question, and how to set it", async () => {
    rmSync(file());
    const before = collector.connections();
    const [en, el] = await ends();
    expect([en.exit, el.exit]).toEqual([2, 2]);
    expect(en.screen + el.screen).not.toContain("[y/N]");
    expect(en.err).toContain("No collector is set");
    expect(el.err).toContain("Δεν έχει οριστεί συλλέκτης");
    expect(collector.connections()).toBe(before);
  });

  it("an address with a key in it: refused, and the key is said nowhere", async () => {
    const key = `otel-key-${"k7".repeat(9)}`;
    for (const value of [
      { otlp: { url: `https://x:${key}@otel.example/v1/traces` } },
      { otlp: { url: `https://otel.example/v1/traces?key=${key}` } },
      { otlp: { url: "https://otel.example/v1/traces", headers: { authorization: key } } },
    ]) {
      set(value);
      const dry = await shop.cli([...EXPORT, "--dry-run"]);
      const seen = [...(await ends()), dry];
      expect(seen.map(({ exit }) => exit)).toEqual([2, 2, 2]);
      for (const said of seen) expect(said.screen).not.toContain(key);
      expect(seen[0]?.err).toContain("config/telemetry.json does not count");
      expect(seen[1]?.err).toContain("Το config/telemetry.json δεν μετράει");
    }
    rmSync(file());
    const log = readFileSync(join(shop.at.home, "logs", "kernel.log"), "utf8");
    expect(log).not.toContain(key);
  });

  it("a run that is not there has its own sentence", async () => {
    const [en, el] = [
      await shop.cli(["trace", "export", "zzzzzzzz"], { isTerminal: true }),
      await shop.cli(["trace", "export", "zzzzzzzz"], { isTerminal: true, env: greek() }),
    ];
    expect([en.exit, el.exit]).toEqual([2, 2]);
    expect(en.err).toContain('no run "zzzzzzzz"');
    expect(el.err).toContain("Δεν υπάρχει εργασία «zzzzzzzz»");
  });
});

describe("a run that may leave this computer", () => {
  it("shows an address that only looks like this computer as another one", async () => {
    const { system } = shop.at;
    const { runs } = await system.call("run.list", { limit: 1 });
    const { contract } = await system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
    const free = { ...contract, run_id: "run-free-1" };
    await system.call("run.submit", {
      contract: { ...free, privacy: { local_only: false, allowed_providers: [] } },
      command_id: free.run_id,
    });
    for (const host of ["127.0.0.1.example", "127.example", "otel.example:4318"]) {
      sendTo(`https://${host}/v1/traces`);
      const words = ["trace", "export", free.run_id, "--dry-run"];
      const [en, el] = [await shop.cli(words), await shop.cli(words, { env: greek() })];
      expect([en.exit, el.exit], en.err).toEqual([0, 0]);
      expect(en.err).toContain(`${host}/v1/traces (another computer)`);
      expect(el.err).toContain(`${host}/v1/traces (άλλος υπολογιστής)`);
    }
  });
});

interface OfBody {
  readonly name: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
}

const ofBody = (body: unknown): readonly OfBody[] =>
  (body as { resourceSpans: { scopeSpans: { spans: OfBody[] }[] }[] }).resourceSpans.flatMap(
    ({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans),
  );
