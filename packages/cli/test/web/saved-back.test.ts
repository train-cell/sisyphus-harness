/**
 * What the page shows with a hidden secret is never saved over the real text (plan Appendix B). The page reads the persona, the providers and the
 * servers of tools, changes a word and sends the whole back, as a person does it. The program is the real `web` command, the files are the
 * ones that the terminal reads.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const WORD = "korydallos_7741_amvrosia_93";
let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
let commands = 0;

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  mkdirSync(join(shop.at.home, "config"), { recursive: true });
  put("SOUL.md", `Να είσαι σύντομος.\nΤο κλειδί μου είναι ${WORD}.\n`);
  put(
    "config/mcp.json",
    JSON.stringify({ mcpServers: { mine: { command: "x", args: [`--l=${WORD}`] } } }),
  );
  await shop.at.owner.call("flags.set", {
    ...{
      command_id: "cmd-back-flag",
      flag_id: "probe.words",
      model_id: "*",
      proven_benefit: false,
    },
    ...{ value: words(`πρώτα ${WORD} μετά`), default_value: words("") },
  });
  await shop.at.owner.call("trust.secret_set", { name: "probe", value: WORD });
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

const words = (value: string) => ({ kind: "text" as const, value });
const at = (file: string) => join(shop.at.home, file);
const put = (file: string, content: string) => writeFileSync(at(file), content, { mode: 0o600 });
const fileOf = (file: string) => readFileSync(at(file), "utf8");

interface Said<T> {
  readonly status: number;
  readonly data: T;
  readonly error?: { readonly code: string; readonly message: string };
}
async function said<T>(method: string, path: string, body?: object): Promise<Said<T>> {
  const command_id = `cmd-back-${++commands}`;
  const init = body === undefined ? { method } : { method, body: { command_id, ...body } };
  const response = await ask(`/api/v1${path}`, init);
  return { status: response.status, ...((await response.json()) as Omit<Said<T>, "status">) };
}
const refused = {
  status: 409,
  error: { code: "ERR_HAS_SECRET", message: expect.stringContaining("at your computer") },
};

it("the persona: the page says that something is hidden, and its text with the stars is not saved", async () => {
  type Soul = { text: string; revision: string; redacted: boolean };
  const { data } = await said<Soul>("GET", "/soul");
  expect(data).toMatchObject({ redacted: true });
  expect(data.text).toContain("είναι ***.");
  const before = fileOf("SOUL.md");
  const next = { expected_revision: data.revision, text: `${data.text}Και ευγενικός.\n` };
  expect(await said("PUT", "/soul", next)).toMatchObject(refused);
  expect(fileOf("SOUL.md")).toBe(before);
  // Whoever writes that part anew says what they want there.
  const anew = { expected_revision: data.revision, text: "Να είσαι σύντομος.\n" };
  const done = await said<Soul>("PUT", "/soul", anew);
  expect([done.status, fileOf("SOUL.md")]).toEqual([200, "Να είσαι σύντομος.\n"]);
  // Stars of one's own hide nothing.
  const stars = { expected_revision: done.data.revision, text: "*** Σημαντικό ***\n" };
  expect(await said("PUT", "/soul", stars)).toMatchObject({ status: 200 });
  expect(fileOf("SOUL.md")).toBe("*** Σημαντικό ***\n");
  expect((await said<Soul>("GET", "/soul")).data).toMatchObject({ redacted: false });
}, 60_000);

it("the providers: a change beside the hidden address does not write the stars into it", async () => {
  const models = JSON.parse(fileOf("config/models.json")) as { providers: object[] };
  models.providers.push({
    ...{ id: "other", dialect: "openai", base_url: `http://127.0.0.1:9/${WORD}` },
    models: [{ id: "m", context_window: 8_000, max_output_tokens: 1_000 }],
  });
  put("config/models.json", JSON.stringify(models));
  type Model = { id: string; context_window: number; max_output_tokens: number };
  type Provider = { id: string; dialect: string; base_url: string; models: Model[] };
  type Setup = { revision: string; default: string; providers: Provider[]; redacted: boolean };
  const { data } = await said<Setup>("GET", "/providers");
  expect(data.redacted).toBe(true);
  expect(JSON.stringify(data)).toContain("127.0.0.1:9/***");
  const providers = data.providers.map((one) => ({
    ...{ id: one.id, dialect: one.dialect, base_url: one.base_url, secret: null },
    models: one.models.map(({ id, context_window, max_output_tokens }) => ({
      ...{ id, context_window, max_output_tokens },
    })),
  }));
  const before = fileOf("config/models.json");
  const next = { expected_revision: data.revision, default: "other/m", providers };
  expect(await said("PUT", "/providers", next)).toMatchObject(refused);
  expect(fileOf("config/models.json")).toBe(before);
}, 60_000);

it("a server of tools: the one with the stars does not take the place of the real one", async () => {
  type Tools = { servers: { name: string; runs: string }[] };
  const { data } = await said<Tools>("GET", "/mcp");
  const [mine] = data.servers;
  expect(mine).toMatchObject({ name: "mine", runs: "x --l=***" });
  const before = fileOf("config/mcp.json");
  const [command, ...args] = mine?.runs.split(" ") ?? [];
  const next = { name: "mine", settings: { command, args: [...args, "--more"] }, replaces: true };
  expect(await said("POST", "/mcp", next)).toMatchObject(refused);
  expect(fileOf("config/mcp.json")).toBe(before);
}, 60_000);

it("a flag: its words with the stars are not saved, and other words are", async () => {
  type Flag = { flag_id: string; model_id: string; value: { value: string } };
  const { data } = await said<{ items: Flag[] }>("GET", "/flags");
  const seen = data.items.find(({ flag_id }) => flag_id === "probe.words");
  expect(seen?.value).toEqual(words("πρώτα *** μετά"));
  const wish = { flag_id: "probe.words", model_id: "*", default_value: words("") };
  const put = (value: string) =>
    said("PUT", "/flags", { ...wish, value: words(value), proven_benefit: false });
  const now = async () =>
    (await shop.at.owner.call("flags.get", { flag_id: "probe.words", model_id: "*" })).value;
  expect(await put("πρώτα *** και μετά")).toMatchObject(refused);
  expect(await now()).toEqual(words(`πρώτα ${WORD} μετά`));
  expect(await put("άλλα")).toMatchObject({ status: 200 });
  expect(await now()).toEqual(words("άλλα"));
  // Stars of one's own hide nothing, and a flag that nobody has set hides nothing either.
  expect(await put("*** ναι ***")).toMatchObject({ status: 200 });
  const fresh = { ...wish, flag_id: "probe.fresh", value: words("***"), proven_benefit: false };
  expect(await said("PUT", "/flags", fresh)).toMatchObject({ status: 200 });
}, 60_000);
