/**
 * Whose words can name a file with `@` (extras §1): only those of a person, once, and only what `read` would give. The program, the kernel, the
 * hooks and the jobs are the real ones, and the model is played.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { many, twoModels } from "./support/two-models.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const put = (name: string, content: string) => writeFileSync(shop.inProject(name), content);
type Server = Awaited<ReturnType<Workshop["scene"]>>;
/** What each request had with it, and what came along as an attachment. */
const requests = (server: Server) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text));
const attached = (server: Server) =>
  requests(server).map((all) => all.filter((one) => one.includes("Attached by the person")).length);

describe("the words that can name a file with @", () => {
  it("are not those of a job that has ended", async () => {
    const server = await shop.scene([
      calls(call("c1", "bash"), args({ command: "echo @named.txt", background: true })),
      bash("sleep 2"),
      says(text("Τέλειωσε.")),
    ]);
    put("named.txt", "αυτό δεν το ζήτησε κανείς\n");
    const going = shop.cli([
      "run",
      "Ξεκίνα τη δουλειά",
      "-m",
      "accept-edits",
      "--wait-minutes",
      "5",
    ]);
    expect((await going).exit).toBe(0);
    const last = requests(server).at(-1) ?? [];
    // The model was told of the end, with the command that has the name in it.
    expect(last.some((one) => one.includes("background job") && one.includes("@named.txt"))).toBe(
      true,
    );
    expect(attached(server)).toEqual([0, 0, 0]);
    expect(last.join()).not.toContain("αυτό δεν το ζήτησε κανείς");
  });

  it("are not those that an agent gives to a helper", async () => {
    expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
    const server = await shop.scene([
      calls(call("h1", "helper"), args({ question: "Τι γράφει το @a.txt;" })),
      says(text("Δεν ξέρω.")),
      says(text("Εντάξει.")),
    ]);
    const said = await shop.cli(["run", "Ρώτα κάποιον", "-m", "accept-edits"]);
    expect(said.exit).toBe(0);
    expect(JSON.stringify(requests(server)[1])).toContain("Τι γράφει το @a.txt;");
    expect(attached(server)).toEqual([0, 0, 0]);
    expect((await shop.cli(["flags", "set", "tools.helper", "off"])).exit).toBe(0);
  });

  it("are not read a second time by whoever goes on with the run, and the file is as the model saw it", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Δεν έγινε."))]);
    put("seen.txt", "όπως ήταν\n");
    const run_id = await cutOff(shop, "Φτιάξε το x όπως λέει το @seen.txt");
    put("seen.txt", "όπως έγινε μετά\n");
    const done = await shop.cli(["resume", run_id]);
    expect(done.exit).toBe(0);
    expect(done.err).not.toContain("attached");
    expect(attached(server)).toEqual([1, 1]);
    const last = (requests(server).at(-1) ?? []).join();
    expect(last).toContain("όπως ήταν");
    expect(last).not.toContain("όπως έγινε μετά");
  });

  it("are read anew for the model that takes the task over after failures, because it begins anew", async () => {
    const { small, large } = await twoModels(
      shop,
      many(calls(call("c1", "read"), args({ path: "nowhere.txt" })), 5),
      [says(text("Εγώ."))],
    );
    put("seen.txt", "όπως ήταν\n");
    const done = await shop.cli(["run", "Εξήγησε το @seen.txt"]);
    expect(done.exit).toBe(0);
    expect(attached(small)[0]).toBe(1);
    expect(attached(large)).toEqual([1]);
    expect(requests(large).flat().join()).toContain("όπως ήταν");
  });

  it("are read when the program was killed before the model had seen what they name", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Δεν έγινε."))]);
    put("seen.txt", "όπως ήταν\n");
    // Here the words named nothing that is there, and the file came later.
    const run_id = await cutOff(shop, "Φτιάξε το x όπως λέει το @later.txt");
    put("later.txt", "ήρθε στο τέλος\n");
    const done = await shop.cli(["resume", run_id]);
    expect(done.exit).toBe(0);
    expect(done.err).toContain("attached later.txt (lines 1-1 of 1)");
    expect(attached(server)).toEqual([0, 1]);
  });

  it("name nothing when the person says that a word with @ is a word like any other", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Εντάξει."))]);
    const goal = "Τι λέει το μήνυμα για το @a.txt;";
    const said = await shop.cli(["run", goal, "--no-attachments"]);
    expect(said.err).not.toContain("attached");
    expect(requests(server)[0]).toContain(goal);
    expect(attached(server)).toEqual([0, 0]);
  });

  it("name nothing on resume either, when the first start had --no-attachments", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Δεν έγινε."))]);
    put("later.txt", "ήρθε στο τέλος\n");
    const run_id = await cutOff(
      shop,
      "Φτιάξε το x όπως λέει το @later.txt",
      async () => undefined,
      ["--no-attachments"],
    );
    const done = await shop.cli(["resume", run_id]);
    expect(done.exit, done.err).toBe(0);
    expect(done.err).not.toContain("attached later.txt");
    expect(requests(server).flat().join()).not.toContain("ήρθε στο τέλος");
  });

  it("put nothing into the changes about which a rule of the person asks first", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("asked.txt", "γι' αυτό ρωτάς πρώτα\n");
    shop.git("add", "asked.txt");
    const rules = join(shop.at.home, "config", "rules.toml");
    const rule = {
      ...{ id: "mine", decision: "ask", globs: ["asked.txt"], reason: "Ρώτα με." },
      ...{ match: ["asked.txt"], not_match: ["a.txt"] },
    };
    const lines = Object.entries(rule).map(([name, value]) => `${name} = ${JSON.stringify(value)}`);
    writeFileSync(
      rules,
      `version = 1\npolicy_version = "1.0.0"\n\n[[path]]\n${lines.join("\n")}\n`,
      {
        mode: 0o600,
      },
    );
    try {
      const said = await shop.cli(["run", "Δες το @staged"]);
      expect(said.err).toContain("@staged is not attached; 1 left out, because a rule closes it");
      expect(requests(server).flat().join()).not.toContain("γι' αυτό ρωτάς πρώτα");
    } finally {
      rmSync(rules);
      shop.git("rm", "--quiet", "--cached", "asked.txt");
    }
  });

  it("name nothing that a hook of the person keeps closed for `read`", async () => {
    const folder = join(shop.at.home, "hooks", "no-gamma");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "guard.mjs"),
      `let input = "";
process.stdin.on("data", (piece) => { input += piece; });
process.stdin.on("end", () => {
  const isClosed = input.includes("gamma.txt");
  process.stdout.write(JSON.stringify(isClosed ? { action: "deny", reason: "not this one" } : { action: "allow", reason: "fine" }));
});
`,
    );
    const manifest = {
      ...{ hook_id: "no-gamma", event: "PreToolUse", priority: 10, security: true },
      ...{ timeout_ms: 2000, command: ["node", "guard.mjs"] },
    };
    writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
    const yes = await shop.cli(["hooks", "approve", "no-gamma"], {
      ...{ isTerminal: true, replies: [["Let exactly this run", "ναι"]] },
    });
    expect(yes.exit).toBe(0);
    const server = await shop.scene([says(text("Ναι."))]);
    put("gamma.txt", "κλειστό\n");
    const said = await shop.cli(["run", "Δες το @gamma.txt και το @a.txt"]);
    expect(said.exit).toBe(0);
    expect(said.err).toContain("the hook no-gamma: not this one");
    expect(said.err).toContain("gamma.txt is not attached: a rule closes it");
    expect(said.err).toContain("attached a.txt");
    expect(attached(server)).toEqual([1]);
    expect(requests(server).flat().join()).not.toContain("κλειστό");
    // The changes of the same file are its words too.
    const again = await shop.scene([says(text("Ναι."))]);
    put("gamma.txt", "κλειστό\n");
    shop.git("add", "gamma.txt");
    put("a.txt", "ανοιχτό\n");
    const changes = await shop.cli(["run", "Δες το @diff"]);
    expect(changes.err).toContain("(1 file; 1 left out, because a rule closes it)");
    expect(requests(again).flat().join()).toContain("+ανοιχτό");
    expect(requests(again).flat().join()).not.toContain("κλειστό");
  });
});
