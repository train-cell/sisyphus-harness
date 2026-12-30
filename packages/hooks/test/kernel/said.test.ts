/** What a hook said is kept as a text of the project, and its span only names it (plan §15): a span never holds a word of anybody. */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { never } from "../support/world.ts";
import {
  about,
  approveScript,
  endScene,
  forgetHooks,
  hooksFor,
  runOf,
  type Scene,
  scene,
} from "./support.ts";

let at: Scene;
beforeAll(async () => {
  at = await scene();
});
afterEach(() => forgetHooks(at));
afterAll(() => endScene(at), 60_000);

const EVENT = { event: "UserPromptSubmit" } as const;
const answers = (reason: string) =>
  `process.stdout.write(${JSON.stringify(JSON.stringify({ action: "allow", reason }))});`;

async function asked() {
  const { grant } = await runOf(at);
  const { hooks } = await hooksFor(at, grant.run);
  const input = about(grant.run, { ...EVENT, prompt: "κάτι", arguments: { source: "goal" } });
  expect((await hooks.dispatch(input, never, 1)).verdict).toBe("allow");
  const spans = await at.system.call("ledger.query_trace", { trace_id: grant.run.run_id });
  return spans.map(({ attributes }) => attributes as Record<string, unknown>);
}

it("the span of a hook names its words by their digest, and they lie in the store of the project", async () => {
  await approveScript(at, "a-speaks", EVENT, answers("λόγια του ελέγχου"));
  const spans = await asked();
  expect(JSON.stringify(spans)).not.toContain("λόγια");
  const sha256 = String(spans[0]?.said_sha256);
  const kept = await at.system.call("store.get_blob", { sha256, project_id: "demo" });
  expect(Buffer.from(kept.data_hex, "hex").toString("utf8")).toBe("λόγια του ελέγχου");
}, 120_000);

it("of an answer with a stored key in it no word is kept", async () => {
  // Built from parts, so that no file of the project holds a word that looks like a key.
  const value = ["korydallos", "7734", "amvrosia", "19"].join("_");
  await at.owner.call("trust.secret_set", { name: "said.key", value });
  // The hook turns it round: a program with the key in its text is not started at all.
  const turned = JSON.stringify([...value].reverse().join(""));
  const tells = `const reason = "κλειδί: " + [...${turned}].reverse().join("");
process.stdout.write(JSON.stringify({ action: "allow", reason }));`;
  await approveScript(at, "a-tells", { ...EVENT, security: false }, tells);
  const [span] = await asked();
  expect(span).toMatchObject({ hook_status: "invalid", decision: null, said_sha256: null });
}, 120_000);

it("a hook that gave no answer has said nothing", async () => {
  await approveScript(at, "a-breaks", { ...EVENT, security: false }, "process.exit(3)");
  const [span] = await asked();
  expect(span).toMatchObject({ hook_status: "crash", said_sha256: null });
}, 120_000);
