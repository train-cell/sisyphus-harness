/** `run --answer FILE`, `run --image FILE` and `run --web`: what a run writes and reads for the person, and the switch of one run. Real program, kernel and runs; the model is played. */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { RunSummary } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { killedAtWork } from "./support/cut-off.ts";
import { switchOff, switchOn } from "./support/team.ts";
import { Thinking } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";
import { until } from "./tui/support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const runs = async (): Promise<RunSummary[]> =>
  ((await shop.at.system.call("run.list", { limit: 500 })) as { runs: RunSummary[] }).runs;
const read = (name: string) => readFileSync(shop.inProject(name), "utf8");
/** A picture of one pixel, as a file of the person: the harness reads PNG and JPEG. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const flagOf = async (flag_id: string) => {
  const { flags } = (await shop.cli(["flags", "--json"])).json() as {
    flags: { flag_id: string; value: unknown }[];
  };
  return flags.find((one) => one.flag_id === flag_id)?.value;
};

describe("run --answer FILE", () => {
  it("writes the last answer of the model into the file, and says where it went", async () => {
    await shop.scene([says(text("Η απάντηση είναι 42."))]);
    const ran = await shop.cli(["run", "Πες μου τον αριθμό", "--answer", "answer.txt"]);
    expect(ran.exit, ran.err).toBe(0);
    expect(read("answer.txt")).toBe("Η απάντηση είναι 42.\n");
    expect(ran.err + ran.out).toContain("answer.txt");
  });

  it("never writes over a file that is there without --force, and begins no run", async () => {
    await shop.scene([says(text("Δύο."))]);
    writeFileSync(shop.inProject("kept.txt"), "παλιό\n");
    const before = (await runs()).length;
    const refused = await shop.cli(["run", "Πες κάτι", "--answer", "kept.txt"]);
    expect(refused.exit).toBe(2);
    expect(refused.err).toContain("--force");
    expect(read("kept.txt")).toBe("παλιό\n");
    expect((await runs()).length).toBe(before);
  });

  it("writes no file when the model gave no answer, and says so", async () => {
    await shop.scene([says(text(""))]);
    const ran = await shop.cli(["run", "Πες τίποτα", "--answer", "empty.txt"]);
    expect(existsSync(shop.inProject("empty.txt"))).toBe(false);
    expect(ran.exit).not.toBe(0);
    expect(ran.err + ran.out).toContain("no answer");
  });

  it("writes over a file that is there with --force", async () => {
    await shop.scene([says(text("Τρία."))]);
    writeFileSync(shop.inProject("again.txt"), "παλιό\n");
    const ran = await shop.cli(["run", "Πες κάτι", "--answer", "again.txt", "--force"]);
    expect(ran.exit, ran.err).toBe(0);
    expect(read("again.txt")).toBe("Τρία.\n");
  });

  it("puts the whole answer in the place of the file: whoever reads the old one reads it to its end", async () => {
    await shop.scene([says(text("Τέσσερα."))]);
    writeFileSync(shop.inProject("real.txt"), "παλιό\n");
    chmodSync(shop.inProject("real.txt"), 0o640);
    symlinkSync("real.txt", shop.inProject("link.txt"));
    const reader = openSync(shop.inProject("real.txt"), "r");
    try {
      const ran = await shop.cli(["run", "Πες κάτι", "--answer", "link.txt", "--force"]);
      expect(ran.exit, ran.err).toBe(0);
      expect(readFileSync(reader, "utf8")).toBe("παλιό\n");
    } finally {
      closeSync(reader);
    }
    expect(read("real.txt")).toBe("Τέσσερα.\n");
    expect(lstatSync(shop.inProject("link.txt")).isSymbolicLink()).toBe(true);
    expect(statSync(shop.inProject("real.txt")).mode & 0o777).toBe(0o640);
    // Nothing of the way there is left.
    const names = readdirSync(shop.root).sort();
    expect(names).toEqual([".git", "AGENTS.md", "a.txt", "link.txt", "real.txt"]);
  });

  it("writes into the file itself where its folder takes no other one", async () => {
    await shop.scene([says(text("Τέσσερα."))]);
    mkdirSync(shop.inProject("closed"));
    writeFileSync(shop.inProject("closed/a.txt"), "παλιό και πιο μεγάλο\n");
    chmodSync(shop.inProject("closed"), 0o500);
    const ran = await shop.cli(["run", "Πες κάτι", "--answer", "closed/a.txt", "--force"]);
    chmodSync(shop.inProject("closed"), 0o700);
    expect([ran.exit, read("closed/a.txt")], ran.err).toEqual([0, "Τέσσερα.\n"]);
  });

  it("writes into what is no file, such as a pipe that another program reads, and leaves it what it is", async () => {
    await shop.scene([says(text("Πέντε."))]);
    const pipe = shop.inProject("pipe");
    execFileSync("mkfifo", [pipe]);
    const reader = spawn("cat", [pipe], { stdio: ["ignore", "pipe", "ignore"] });
    const heard: Buffer[] = [];
    reader.stdout.on("data", (piece: Buffer) => heard.push(piece));
    const gone = once(reader, "close");
    try {
      const ran = await shop.cli(["run", "Πες κάτι", "--answer", "pipe", "--force"]);
      expect(ran.exit, ran.err).toBe(0);
      expect(lstatSync(pipe).isFIFO()).toBe(true);
      await gone;
    } finally {
      reader.kill();
    }
    expect(Buffer.concat(heard).toString("utf8")).toBe("Πέντε.\n");
  });

  /** What happens to the place of the answer while the model thinks. */
  const meanwhile = async (name: string, act: () => void) => {
    const model = new Thinking();
    const server = await shop.scene([says(text("Έξι.", 1))], { sleep: model.sleep });
    mkdirSync(shop.inProject("out"));
    const running = shop.cli(["run", "Πες κάτι", "--answer", name]);
    await until(() => server.player.requests.length === 1);
    act();
    model.goOn();
    return running;
  };

  it("does not end well when the file came there meanwhile, which stays as it is", async () => {
    const ran = await meanwhile("out/a.txt", () =>
      writeFileSync(shop.inProject("out/a.txt"), "άλλου\n"),
    );
    expect([ran.exit, read("out/a.txt")], ran.err).toEqual([6, "άλλου\n"]);
    expect(ran.out).toContain("succeeded");
    expect(ran.err.replace(/\s+/g, " ")).toContain("a file is there now");
    expect(readdirSync(shop.inProject("out"))).toEqual(["a.txt"]);
  });

  it("does not end well either when the folder is gone, and the receipt is there all the same", async () => {
    const ran = await meanwhile("out/a.txt", () =>
      rmSync(shop.inProject("out"), { recursive: true }),
    );
    expect(ran.exit, ran.err).toBe(6);
    expect(ran.out).toContain("succeeded");
    expect(ran.err.replace(/\s+/g, " ")).toContain("the answer is not in");
  });
});

describe("run --image FILE", () => {
  it("names the picture in the goal, as @FILE does", async () => {
    await shop.scene([says(text("Βλέπω μια εικόνα."))]);
    writeFileSync(shop.inProject("shot.png"), PIXEL);
    const ran = await shop.cli(["run", "Τι βλέπεις;", "--image", "shot.png"]);
    expect(ran.exit, ran.err).toBe(0);
    const goal = (await runs()).find((run) => run.goal.startsWith("Τι βλέπεις;"))?.goal;
    expect(goal).toBe("Τι βλέπεις; @shot.png");
  });

  it("refuses a file that is no picture the harness reads, before anything begins", async () => {
    await shop.scene([says(text("Όχι."))]);
    writeFileSync(shop.inProject("notes.txt"), "κείμενο\n");
    const before = (await runs()).length;
    for (const name of ["notes.txt", "missing.png"]) {
      const refused = await shop.cli(["run", "Τι βλέπεις;", "--image", name]);
      expect(refused.exit, name).toBe(2);
      expect(refused.err, name).toContain(name);
    }
    expect((await runs()).length).toBe(before);
  });

  it("names the picture for the project, also from a folder below it", async () => {
    await shop.scene([says(text("Βλέπω."))]);
    const below = shop.inProject("εικόνες (νέες)");
    mkdirSync(below);
    writeFileSync(join(below, "shot 1.png"), PIXEL);
    // Another picture has the same name where the project begins: it is not the one that was meant.
    writeFileSync(shop.inProject("shot 1.png"), PIXEL);
    // The shell can stand there by a link, and the project has the name of its folder without links.
    const link = join(shop.at.home, "..", "σύνδεσμος");
    symlinkSync(below, link);
    const ran = await shop.cli(["run", "Από κάτω;", "--image", "shot 1.png"], { cwd: link });
    expect(ran.exit, ran.err).toBe(0);
    const goal = (await runs()).find((run) => run.goal.startsWith("Από κάτω;"))?.goal;
    expect(goal).toBe('Από κάτω; @"εικόνες (νέες)/shot 1.png"');
  });

  it("names a picture that lies outside of the project by its whole place", async () => {
    await shop.scene([says(text("Βλέπω."))]);
    const outside = realpathSync(join(shop.at.home, ".."));
    writeFileSync(join(outside, "outside.png"), PIXEL);
    const ran = await shop.cli(["run", "Από έξω;", "--image", "outside.png", "-C", shop.root], {
      cwd: outside,
    });
    expect(ran.exit, ran.err).toBe(0);
    const goal = (await runs()).find((run) => run.goal.startsWith("Από έξω;"))?.goal;
    expect(goal).toContain(join(outside, "outside.png"));
  });

  it("goes along once, also when the words take the rights of the run away", async () => {
    await shop.scene([says(text("Ναι.")), says(text("Βλέπω."))]);
    writeFileSync(shop.inProject("once.png"), PIXEL);
    expect((await shop.cli(["run", "Ξεκίνα"])).exit).toBe(0);
    const rules = async (value: string) =>
      (await shop.cli(["flags", "set", "context.follow_up_rules", value])).exit;
    expect(await rules("on")).toBe(0);
    const words = "μόνο δες, μην αλλάξεις τίποτα";
    const ran = await shop.cli(["run", words, "--continue", "--image", "once.png"]);
    expect(await rules("off")).toBe(0);
    expect(ran.exit, ran.err).toBe(0);
    const [last] = await runs();
    expect(last?.goal).toBe(`${words} @once.png`);
    const { contract } = await shop.at.system.call("run.get", { run_id: last?.run_id ?? "" });
    expect(contract.mode).toBe("plan");
  });

  it("goes neither with --no-attachments", async () => {
    writeFileSync(shop.inProject("pic.png"), PIXEL);
    const refused = await shop.cli([
      "run",
      "Τι βλέπεις;",
      "--image",
      "pic.png",
      "--no-attachments",
    ]);
    expect(refused.exit).toBe(2);
    expect(refused.err).toContain("--no-attachments");
  });
});

describe("run --web", () => {
  it("gives the model the tool web for this run, and stores no switch", async () => {
    writeFileSync(
      join(shop.at.home, "config", "search.json"),
      JSON.stringify({ searxng: "http://127.0.0.1:9/find/" }),
    );
    const server = await shop.scene([says(text("Έτοιμο."))]);
    expect(await flagOf("tools.web")).toBe(false);
    const ran = await shop.cli(["run", "Ψάξε κάτι", "--web"], { isTerminal: true, columns: 200 });
    expect(ran.exit, ran.err).toBe(0);
    expect(server.player.requests[0]?.request.tools.map(({ name }) => name)).toContain("web");
    expect(await flagOf("tools.web")).toBe(false);
  });

  it("gives no tool web to a run without --web", async () => {
    const server = await shop.scene([says(text("Έτοιμο."))]);
    expect((await shop.cli(["run", "Πες κάτι"])).exit).toBe(0);
    expect(server.player.requests[0]?.request.tools.map(({ name }) => name)).not.toContain("web");
  });

  it("is refused, with the file to set up, when no search service is set up", async () => {
    rmSync(join(shop.at.home, "config", "search.json"), { force: true });
    const before = (await runs()).length;
    const refused = await shop.cli(["run", "Ψάξε κάτι", "--web"]);
    expect(refused.exit).toBe(2);
    expect(refused.err).toContain("--web needs a search service");
    expect(refused.err).toContain("config/search.json");
    expect((await runs()).length).toBe(before);
  });

  it("is refused in words that name the file, when the file has no address", async () => {
    writeFileSync(join(shop.at.home, "config", "search.json"), JSON.stringify({}));
    const refused = await shop.cli(["run", "Ψάξε κάτι", "--web"]);
    expect(refused.exit).toBe(2);
    expect(refused.err).toContain("search.json");
  });

  it("stays with a run that another program goes on with", async () => {
    writeFileSync(
      join(shop.at.home, "config", "search.json"),
      JSON.stringify({ searxng: "http://127.0.0.1:9/find/" }),
    );
    await shop.scene([says(text("Κανείς δεν ρώτησε."))]);
    const id = await killedAtWork(shop, "Ψάξε κάτι", undefined, ["--web"]);
    const server = await shop.modelSays([says(text("Έτοιμο."))]);
    const on = await shop.cli(["resume", id], { isTerminal: true, columns: 200 });
    expect(on.exit, on.screen).toBe(0);
    expect(server.player.requests.at(-1)?.request.tools.map(({ name }) => name)).toContain("web");
  });

  it("is for one agent, and says when a plan has none", async () => {
    const server = await shop.scene([says(text("Έτοιμο."))]);
    const before = (await runs()).length;
    const several = await shop.cli(["run", "Ψάξε κάτι", "--web", "--plan-first"]);
    expect([several.exit, several.err.includes("--web goes with one agent")]).toEqual([2, true]);
    expect((await runs()).length).toBe(before);
    const plan = await shop.cli(["run", "Ψάξε κάτι", "--web", "--mode", "plan"]);
    expect(plan.exit, plan.err).toBe(0);
    expect(plan.err.replace(/\s+/g, " ")).toContain("a plan has no tool web");
    expect(server.player.requests).toHaveLength(1);
    // With the switch on several agents would do a task that says nothing about it.
    await switchOn(shop, "planned");
    const other = await shop.modelSays([says(text("Έτοιμο."))]);
    const words = ["run", "Ψάξε κάτι", "--web", "--mode", "accept-edits"];
    const one = await shop.cli(words, { isTerminal: true, columns: 200 });
    await switchOff(shop, "planned");
    expect(one.exit, one.err).toBe(0);
    expect(other.player.requests).toHaveLength(1);
  });

  it("goes neither with --all-off", async () => {
    writeFileSync(
      join(shop.at.home, "config", "search.json"),
      JSON.stringify({ searxng: "http://127.0.0.1:9/find/" }),
    );
    const refused = await shop.cli(["run", "Ψάξε κάτι", "--web", "--all-off"]);
    expect(refused.exit).toBe(2);
    expect(refused.err).toContain("--all-off");
  });
});
