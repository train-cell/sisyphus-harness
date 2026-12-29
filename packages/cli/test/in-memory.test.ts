/**
 * The model that a person has in the memory of a model server (plan §5.2 "never push a user's loaded model out of memory"): work that the
 * harness begins by itself waits for it, and a task of the person says what its own model may put out. The kernel, the program and the line are
 * real. stands in: the model servers, which speak the answers of the real ones. A real server is the owner's and is not touched here.
 */
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeServers, LM_STUDIO, serve } from "../../router/test/support/server.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Turn } from "../src/team/home-line.ts";
import { BeforeRequests, memoryFor, waitsForMemory } from "../src/team/in-memory.ts";
import { OneModel, running } from "./support/one-model.ts";
import { Workshop } from "./support/workshop.ts";

const ARM = resolve(import.meta.dirname, "../../../evals/arena/ours.ts");
const homes: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await closeServers();
});
afterAll(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

type Asked = Parameters<BeforeRequests["waits"]>[0];
const model = (base_url: string, id = "night:4b") =>
  ({ name: `here/${id}`, provider: { id: "here", base_url }, info: { id } }) as unknown as Asked;
const never = new AbortController().signal;

describe("what a request finds in the memory of a server", () => {
  const said = (...names: string[]) => ({
    state: "answers" as const,
    loaded: names.map((name) => ({ name, memory_bytes: null, until_ms: null })),
  });

  it("is its own model, nothing, another one, or something that nobody knows", () => {
    expect(memoryFor("night:4b", said("night:4b", "chat:30b"))).toEqual({ state: "free" });
    expect(memoryFor("night:4b", said())).toEqual({ state: "free" });
    expect(memoryFor("night:4b", said("chat:30b"))).toEqual({
      ...{ state: "other", loaded: ["chat:30b"] },
    });
    // Another size of it is another model, and a name without a size is the newest one.
    expect(memoryFor("night", said("night:4b")).state).toBe("other");
    expect(memoryFor("Night", said("night:latest")).state).toBe("free");
    expect(memoryFor("team/night", said("team/night:latest")).state).toBe("free");
    expect(memoryFor("night:4b", { state: "answers", loaded: null }).state).toBe("unknown");
    expect(memoryFor("night:4b", { state: "no_answer" }).state).toBe("unknown");
    expect(memoryFor("night:4b", { state: "wants_key" }).state).toBe("unknown");
    // A server that is somewhere else has no memory of this computer.
    expect(memoryFor("night:4b", { state: "not_asked" }).state).toBe("free");
  });

  it("holds work in the background for as long as another model is there, and says it once", async () => {
    const server = await serve(running("chat:30b"));
    const before = new BeforeRequests(true);
    const turns: Turn[] = [];
    let isOut = false;
    const waits = before
      .waits(model(server.baseUrl), never, (turn) => turns.push(turn))
      .then(() => {
        isOut = true;
      });
    await expect.poll(() => server.asked.filter((one) => one.includes("/api/ps")).length).toBe(2);
    expect([isOut, turns]).toEqual([false, [{ phase: "waits_for_turn", loaded: ["chat:30b"] }]]);
    server.answers = running();
    await waits;
    expect(turns.slice(1)).toEqual([{ phase: "has_turn", waited_ms: expect.any(Number) }]);
    // Nothing was asked that loads or puts out anything.
    expect(new Set(server.asked)).toEqual(new Set(["GET /v1/models", "GET /api/ps"]));
  });

  it("ends the wait at a stop, with the reason of the stop", async () => {
    const server = await serve(running("chat:30b"));
    const stop = new AbortController();
    const waits = new BeforeRequests(true).waits(model(server.baseUrl), stop.signal, () =>
      stop.abort(new Error("stopped")),
    );
    await expect(waits).rejects.toThrow("stopped");
  });

  it("gives the turn back when another model has come while the request stood in the line", async () => {
    const server = await serve(running("chat:30b"));
    expect(await new BeforeRequests(true).mayGo(model(server.baseUrl))).toBe(false);
  });

  it("is no loss when the task has brought it there itself, only what others have is", async () => {
    const server = await serve(running());
    const before = new BeforeRequests(true);
    expect(await before.mayGo(model(server.baseUrl))).toBe(true);
    server.answers = running("night:4b");
    const critic = model(server.baseUrl, "critic:4b");
    expect(await before.mayGo(critic)).toBe(true);
    // For other work it is somebody's model, also when the look is a new one.
    expect(await new BeforeRequests(true).mayGo(model(server.baseUrl, "other:4b"))).toBe(false);
    await new Promise((done) => setTimeout(done, 2_100));
    expect(await before.mayGo(model(server.baseUrl, "third:4b"))).toBe(true);
    expect(await new BeforeRequests(true).mayGo(model(server.baseUrl, "other:4b"))).toBe(false);
  });

  it("lets work in the background go on when nobody knows it, and says that", async () => {
    // Its list has no word about the memory, as that of oMLX.
    const server = await serve(LM_STUDIO("night:4b"));
    const turns: Turn[] = [];
    const hears = (turn: Turn) => turns.push(turn);
    const before = new BeforeRequests(true);
    await before.waits(model(server.baseUrl), never, hears);
    expect(await before.mayGo(model(server.baseUrl), hears)).toBe(true);
    expect(await before.mayGo(model(server.baseUrl), hears)).toBe(true);
    expect(turns).toEqual([{ phase: "loaded_unknown", model: "here/night:4b" }]);
    // A person hears nothing of it.
    turns.length = 0;
    expect(await new BeforeRequests(false).mayGo(model(server.baseUrl), hears)).toBe(true);
    expect(turns).toEqual([]);
  });

  it("is asked once for many requests of a person, and none of them waits", async () => {
    const server = await serve(running("chat:30b"));
    const before = new BeforeRequests(false);
    const turns: Turn[] = [];
    for (let time = 0; time < 5; time += 1) {
      await before.waits(model(server.baseUrl), never, (turn) => turns.push(turn));
      expect(await before.mayGo(model(server.baseUrl), (turn) => turns.push(turn))).toBe(true);
    }
    expect(turns).toEqual([{ phase: "puts_out", model: "here/night:4b", loaded: ["chat:30b"] }]);
    expect(server.asked).toHaveLength(2);
  });

  it("is a reason for work in the background, when it is about the model that the owner has chosen", async () => {
    const homeWith = (base_url: string, chosen: string | null) => {
      const home = mkdtempSync(join(tmpdir(), "in-memory-"));
      homes.push(home);
      mkdirSync(join(home, "config"));
      const models = [{ id: "night:4b", context_window: 8_192, max_output_tokens: 1_024 }];
      const file = {
        default: chosen,
        providers: [{ id: "here", dialect: "openai", base_url, models }],
      };
      writeFileSync(join(home, "config/models.json"), JSON.stringify(file));
      return home;
    };
    const [other, own] = [await serve(running("chat:30b")), await serve(running("night:4b"))];
    expect(await waitsForMemory(homeWith(other.baseUrl, "here/night:4b"))).toEqual([
      "loaded_model",
    ]);
    expect(await waitsForMemory(homeWith(own.baseUrl, "here/night:4b"))).toEqual([]);
    expect(await waitsForMemory(homeWith(other.baseUrl, null))).toEqual([]);
    expect(await waitsForMemory(join(tmpdir(), "no-such-home"))).toEqual([]);
  });
});

describe("a real task", () => {
  let shop: Workshop;
  let server: OneModel;
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterEach(() => server.close());
  afterAll(async () => {
    await closeReplays();
    await shop.close();
  });

  async function begins(...loaded: string[]): Promise<void> {
    // The folder of the project. The model that says this is never asked.
    await shop.scene([says(text("Κανείς δεν με ρώτησε."))]);
    server = new OneModel(...loaded);
    shop.models(await server.settings());
  }
  const turnsOf = async (goal: string) => {
    const { runs } = await shop.at.system.call("run.list", { limit: 500 });
    const run_id = runs.find((run) => run.goal === goal)?.run_id;
    if (run_id === undefined) return [];
    const { events } = await shop.at.system.call("run.events", { run_id, limit: 500 });
    return events
      .map(({ payload }) => payload as { readonly phase?: string })
      .filter(({ phase }) => /_turn$|^puts_out$|^loaded_unknown$/u.test(phase ?? ""));
  };

  it("of the harness sends its model nothing until the model of the person has left the memory", async () => {
    await begins("chat:30b");
    vi.stubEnv("HARNESS_ORIGIN", "evolve_trial");
    const goal = "Τι δοκιμάζει η νύχτα;";
    const going = shop.cli(["run", goal]);
    await expect
      .poll(() => turnsOf(goal), { timeout: 60_000 })
      .toEqual([{ phase: "waits_for_turn", loaded: ["chat:30b"] }]);
    const looks = server.times("/api/ps");
    await expect.poll(() => server.times("/api/ps"), { timeout: 20_000 }).toBeGreaterThan(looks);
    expect([server.times("/v1/chat/completions"), server.loaded]).toEqual([0, ["chat:30b"]]);
    server.loaded = [];
    const ran = await going;
    expect(ran.exit, ran.screen).toBe(0);
    expect(server.times("/v1/chat/completions")).toBe(1);
    expect((await turnsOf(goal)).map(({ phase }) => phase)).toEqual(["waits_for_turn", "has_turn"]);
    expect(ran.screen.replaceAll(/\s+/gu, " ")).toContain(
      "chat:30b is in the memory of the model server",
    );
  });

  it("of the baseline of a trial waits as well, although it is a run like one of a person", async () => {
    await begins("chat:30b");
    const folder = mkdtempSync(join(tmpdir(), "in-memory-"));
    homes.push(folder);
    const [home, work, settings] = ["home", "work", "settings"].map((one) => join(folder, one));
    for (const one of [home, work, settings] as string[]) mkdirSync(one, { mode: 0o700 });
    copyFileSync(join(shop.at.home, "config/models.json"), join(settings as string, "models.json"));
    writeFileSync(join(settings as string, "flags.json"), "{}");
    const words = ["work", "--model", "night:4b", "--local", "--settings", settings as string];
    const child = spawn(process.execPath, [ARM, ...words], {
      cwd: work,
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: folder,
        TMPDIR: tmpdir(),
        APP_HOME: home,
      },
      stdio: ["pipe", "ignore", "pipe"],
    });
    let err = "";
    child.stderr.on("data", (piece) => {
      err += piece;
    });
    child.stdin.end("Τι κάνει το έργο;");
    const gone = new Promise((done) => child.once("close", done));
    // Whoever only begins looks three times at the most, and whoever waits looks on and on.
    await expect.poll(() => server.times("/api/ps"), { timeout: 60_000 }).toBeGreaterThan(5);
    expect(server.times("/v1/chat/completions")).toBe(0);
    server.loaded = [];
    expect(await gone, err).toBe(0);
    expect(server.times("/v1/chat/completions")).toBeGreaterThan(0);
  });

  it("of a person goes on, and says before its first request which model that may put out", async () => {
    await begins("chat:30b");
    const goal = "Τι ρωτά ο άνθρωπος;";
    const ran = await shop.cli(["run", goal]);
    expect(ran.exit, ran.screen).toBe(0);
    expect(ran.screen.replaceAll(/\s+/gu, " ")).toContain(
      "here/night:4b is not in memory yet, and its server may put chat:30b out for it",
    );
    expect(await turnsOf(goal)).toEqual([
      { phase: "puts_out", model: "here/night:4b", loaded: ["chat:30b"] },
    ]);
    expect(server.asked.indexOf("/api/ps")).toBeLessThan(
      server.asked.indexOf("/v1/chat/completions"),
    );
    // The next task finds its model there.
    const next = await shop.cli(["run", "Και μετά;"]);
    expect([next.exit, await turnsOf("Και μετά;")]).toEqual([0, []]);
  });
});
