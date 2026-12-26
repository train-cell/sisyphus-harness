/** `doctor --bundle FILE` over the real kernel (plan §15, R23): the preview comes first and writes nothing; only `--yes` or a yes writes
 * the file; the file is never written over a file that is there; the planted name, mail address, phone number and model are not in it,
 * nor on the screen. stands in: the replay server, for a real model, which would cost money. */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";

const NAME = "Γιάννης Παπαδόπουλος";
const MAIL = "giannis.papadopoulos@example.com";
const PHONE = "+30 210 0000000";
const PROVIDER = "giannis-provider";
const MODEL_ID = "Γιάννη-μοντέλο";
const MODEL = `${PROVIDER}/${MODEL_ID}`;
const PLANTED = [
  NAME,
  MAIL,
  PHONE,
  PROVIDER,
  MODEL_ID,
  MODEL,
  "Γιάννης",
  "Παπαδόπουλος",
  "giannis",
];
const GOAL = `Γράψε στον ${NAME}, ${MAIL}, ${PHONE}`;

let shop: Workshop;
let folder: string;

beforeAll(async () => {
  shop = await Workshop.open();
  // The project folder is made by `scene`; the folder of the bundles is inside it.
  await shop.scene([bash("echo ok", "c1"), says(text("Τέλος."))]);
  folder = shop.inProject("bundles");
  mkdirSync(folder, { recursive: true });
  // One run that is cut off after its first turn: its state is budget_exhausted, and its goal holds the planted words.
  const ran = await shop.cli(["run", GOAL, "--max-turns", "1"]);
  expect(ran.exit).toBe(5);
  shop.models({
    default: MODEL,
    providers: [
      {
        id: PROVIDER,
        dialect: "openai",
        base_url: "http://127.0.0.1:9",
        secret: null,
        models: [{ id: MODEL_ID, context_window: null, max_output_tokens: null, price: null }],
      },
    ],
  });
}, 120_000);
afterAll(async () => {
  await shop.close();
});

function planted(said: { out: string; err: string }): void {
  for (const word of PLANTED) {
    expect(said.out, word).not.toContain(word);
    expect(said.err, word).not.toContain(word);
  }
}

it("shows what it would write, and writes nothing when nobody can say yes", async () => {
  const file = join(folder, "without-yes.json");
  const said = await shop.cli(["doctor", "--no-servers", "--bundle", file]);
  expect(said.exit, said.err).toBe(3);
  expect(existsSync(file)).toBe(false);
  expect(said.err).toContain("Taken out or left out");
  planted(said);
});

it("writes the file with --yes: its sections, owner-only, and no planted name, mail, phone or model", async () => {
  const file = join(folder, "with-yes.json");
  const said = await shop.cli(["doctor", "--no-servers", "--bundle", file, "--yes"]);
  expect(said.exit, said.err).toBe(0);
  const content = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  expect(Object.keys(content)).toEqual([
    "versions",
    "system",
    "app_folder",
    "checks",
    "settings",
    "failed_runs",
  ]);
  const raw = readFileSync(file, "utf8");
  for (const word of PLANTED) expect(raw, word).not.toContain(word);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  planted(said);
});

it("never writes over a file that is there", async () => {
  const file = join(folder, "kept.json");
  writeFileSync(file, "kept");
  const said = await shop.cli(["doctor", "--no-servers", "--bundle", file, "--yes"]);
  expect(said.exit, said.err).toBe(2);
  expect(said.err).toContain("is there already");
  expect(readFileSync(file, "utf8")).toBe("kept");
});

it("refuses a folder that is not there, and writes nothing", async () => {
  const file = join(folder, "no-such-folder", "bundle.json");
  const said = await shop.cli(["doctor", "--no-servers", "--bundle", file, "--yes"]);
  expect(said.exit, said.err).toBe(2);
  expect(said.err).toContain("is not there");
  expect(existsSync(file)).toBe(false);
});

it("answers with --json one value, the file and what was taken out, and no planted word", async () => {
  const file = join(folder, "json.json");
  const said = await shop.cli(["doctor", "--no-servers", "--bundle", file, "--yes", "--json"]);
  expect(said.exit, said.err).toBe(0);
  const answer = said.json() as { written: string; redactions: { what: string; count: number }[] };
  expect(answer.written).toBe(file);
  expect(answer.redactions.some(({ what }) => what.startsWith("goals of"))).toBe(true);
  planted(said);
});
