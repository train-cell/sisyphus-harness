/**
 * The phone and more than one project (plan §13, function 1: "the harness finds the project (asks if unsure)"). The owner names the projects at
 * the computer. The `gateway` program, the kernel, the runs and the folders are real; the channel is the played one.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { named } from "../src/gateway/phone-projects.ts";
import { projectId } from "../src/work/project.ts";
import { OwnerPhone } from "./support/owner-phone.ts";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let phone: OwnerPhone;
let shop: string;
let garden: string;
const at = { isTerminal: true, columns: 200 };
const yes = { ...at, replies: [["May your phone give work in", "y"]] as [string, string][] };
const command = (action: string, folder: string, more = {}) =>
  phone.shop.cli(["gateway", "whatsapp", action, folder], more);
const ownerFile = () => join(phone.shop.at.home, "gateways", "whatsapp", "owner.json");

/** One more project beside the one of the workshop, with a commit of its own. */
function projectBeside(name: string): string {
  const root = join(dirname(phone.shop.root), name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "a.txt"), "a\n");
  const git = (...words: string[]) => execFileSync("git", ["-C", root, ...words]);
  git("init", "--quiet", "-b", "main");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "first");
  return realpathSync(root);
}
const runsOf = async (root: string) =>
  (await phone.shop.at.system.call("run.list", { project_id: projectId(root), limit: 50 })).runs;

beforeEach(async () => {
  phone = await OwnerPhone.open();
  shop = phone.shop.root;
  garden = projectBeside("κήπος");
});

describe("the projects of the phone", () => {
  it("are asked for when a message names none of two, and the named one gets the work", async () => {
    for (const root of [shop, garden])
      expect((await command("add-project", root, yes)).exit).toBe(0);
    await phone.shop.scene([says(text("Πότισα."))]);
    await phone.gateway();
    const asked = await phone.asks("πότισε τα λουλούδια");
    expect(asked).toContain("Δεν ξέρω σε ποιο έργο");
    expect(asked).toContain(`#${basename(shop).replaceAll(" ", "-")}`);
    expect(asked).toContain("#κήπος");
    expect([...(await runsOf(shop)), ...(await runsOf(garden))]).toEqual([]);

    expect(await phone.asks("#κηπος πότισε τα λουλούδια")).toContain("Πότισα.");
    expect(await runsOf(garden)).toHaveLength(1);
    expect(await runsOf(shop)).toEqual([]);
  });

  it("are gone with the next message when the owner takes them away, and no program has begun anew", async () => {
    for (const root of [shop, garden]) await command("add-project", root, yes);
    await phone.shop.scene([says(text("Πότισα."))]);
    await phone.gateway();
    expect((await command("remove-project", garden)).exit).toBe(0);
    const refused = await phone.asks("#κήπος πότισε τα λουλούδια");
    expect(refused).toContain("Δεν ξέρω σε ποιο έργο");
    expect(refused).not.toContain("#κήπος");
    expect(await runsOf(garden)).toEqual([]);
    // One is left, so nobody has to name it.
    expect(await phone.asks("πότισε τα λουλούδια")).toContain("Πότισα.");
    expect(await runsOf(shop)).toHaveLength(1);
  });

  it("are not the folders whose tests may start: that yes gives the phone nothing", async () => {
    const pack = { name: "k", version: "1.0.0", scripts: { test: "node --version" } };
    writeFileSync(join(garden, "package.json"), JSON.stringify(pack));
    const allowed = await phone.shop.cli(["folders", "allow", garden], {
      ...{ ...at, replies: [["Let this folder start these", "y"]] },
    });
    expect(allowed.exit, allowed.screen).toBe(0);
    await phone.gateway();
    const said = await phone.asks("#κήπος πότισε τα λουλούδια");
    expect(said).toContain("Δεν ξέρω σε ποιο έργο");
    expect(said).not.toContain("#κήπος");
    expect(await runsOf(garden)).toEqual([]);
  });

  it("leave a folder out that has gone, and say its name no more", async () => {
    for (const root of [shop, garden]) await command("add-project", root, yes);
    renameSync(garden, `${garden}-old`);
    await phone.shop.scene([says(text("Έγινε."))]);
    await phone.gateway();
    expect(await phone.asks("πότισε τα λουλούδια")).toContain("Έγινε.");
    expect(await runsOf(shop)).toHaveLength(1);
  });
});

describe("the command of the owner", () => {
  it("gives nothing without a person, and nothing after a no", async () => {
    const alone = await command("add-project", garden);
    expect(alone.exit).toBe(3);
    expect(`${alone.out}${alone.err}`).toContain("only you can give your phone a project");
    const no = await command("add-project", garden, {
      ...{ ...at, replies: [["May your phone give work in", "n"]] },
    });
    expect(no.exit).toBe(3);
    expect(() => readFileSync(ownerFile())).toThrow("ENOENT");
  });

  it("brings nothing back that another terminal has taken away while the question was open", async () => {
    const place = ownerFile();
    mkdirSync(dirname(place), { recursive: true, mode: 0o700 });
    const write = (rules: object) => writeFileSync(place, JSON.stringify(rules), { mode: 0o600 });
    const meanwhile = (question: string, left: object) => ({
      ...at,
      replies: [
        [
          question,
          () => {
            write(left);
            return "y";
          },
        ] as const,
      ],
    });
    write({ allow_screenshots: true, projects: [shop] });
    const first = meanwhile("May your phone give work in", { timezone: "Europe/Athens" });
    expect((await command("add-project", garden, first)).exit).toBe(0);
    const now = () => JSON.parse(readFileSync(place, "utf8")) as object;
    expect(now()).toEqual({ timezone: "Europe/Athens", projects: [garden] });
    const second = meanwhile("Send such pictures when your phone asks", { projects: [shop] });
    const allowed = await phone.shop.cli(["gateway", "whatsapp", "allow-screenshots"], second);
    expect(allowed.exit, allowed.screen).toBe(0);
    expect(now()).toEqual({ projects: [shop], allow_screenshots: true });
  });

  it("keeps the other lines of the owner's file, and shows the projects in the status", async () => {
    mkdirSync(dirname(ownerFile()), { recursive: true, mode: 0o700 });
    writeFileSync(ownerFile(), JSON.stringify({ timezone: "Europe/Athens" }), { mode: 0o600 });
    expect((await command("add-project", garden, yes)).exit).toBe(0);
    expect(JSON.parse(readFileSync(ownerFile(), "utf8"))).toEqual({
      ...{ timezone: "Europe/Athens", projects: [garden] },
    });
    const status = await phone.shop.cli(["gateway", "whatsapp", "status"]);
    expect(status.out).toContain(`project: #κήπος  ${garden}`);
    expect((await command("remove-project", garden)).exit).toBe(0);
    expect(JSON.parse(readFileSync(ownerFile(), "utf8"))).toEqual({ timezone: "Europe/Athens" });
    const again = await phone.shop.cli(["gateway", "whatsapp", "status"]);
    expect(again.out).toContain("projects: the one in which the gateway works");
    expect((await command("remove-project", garden)).exit).toBe(2);
    expect((await command("status", garden)).exit).toBe(2);
  });
});

describe("the names of the projects", () => {
  const names = (...roots: string[]) => named(roots).map(({ name }) => name);
  it("are the last folder, and as many folders above it as it takes to tell two apart", () => {
    expect(names("/work/shop", "/work/notes")).toEqual(["shop", "notes"]);
    expect(names("/work/api", "/play/api")).toEqual(["work-api", "play-api"]);
    expect(names("/x/work/api", "/x/play/api", "/y/work-api")).toEqual([
      ...["x-work-api", "play-api", "y-work-api"],
    ]);
    // The channel reads these as the same word.
    expect(names("/a/Κήπος", "/b/κηπος")).toEqual(["a-Κήπος", "b-κηπος"]);
  });
});
