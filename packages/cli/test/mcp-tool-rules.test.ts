/**
 * A rule of the person about one value of a tool of a server (plan §6.2, H12), in a real run. The kernel is the real one, and the server is
 * played on this computer.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeServers, overHttp } from "../../mcp/test/support/servers.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Around, Said } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
  await closeServers();
});

const RULES = `version = 1
policy_version = "1.0.0"

[[tool]]
id = "only-hello"
decision = "allow"
server = "tickets"
tool = "echo"
when = { text = ["γεια", "καλημέρα"] }
reason = "Ένας χαιρετισμός."
match = [{ text = "γεια" }]
not_match = [{ text = "αντίο" }]
`;
const flat = ({ screen }: Said): string => stripVTControlCharacters(screen).replaceAll(/\s+/g, " ");
const QUESTION = "tickets: echo";

it("lets exactly this call of a server of the person's own file through without a question, and asks about every other one", async () => {
  const server = await overHttp();
  const { kind: type, url } = server.settings;
  const entry = JSON.stringify({ mcpServers: { tickets: { type, url } } });
  const says_ = (...replies: ("y" | "n")[]): Around => ({
    isTerminal: true,
    replies: replies.map((one) => ["[y", one] as const),
  });
  const run = async (around: Around) => {
    const said = ["γεια", "αντίο"].map((word, at) =>
      calls(call(`e${at}`, "mcp__tickets__echo"), args({ text: word })),
    );
    const load = calls(call("c1", "tool_search"), args({ load: ["mcp__tickets__echo"] }));
    const replay = await shop.scene([load, ...said, says(text("Έτοιμο."))]);
    const goes = () => shop.cli(["run", "--mode", "accept-edits", "Χαιρέτα"], around);
    return { goes, heard: () => JSON.stringify(replay.player.requests.at(-1)) };
  };
  const config = join(shop.at.home, "config");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "rules.toml"), RULES, { mode: 0o600 });

  writeFileSync(join(config, "mcp.json"), entry, { mode: 0o600 });
  const own = await run(says_("y", "n"));
  const ran = await own.goes();
  // One question is about the connection, and one about the second call.
  expect(flat(ran).split("[y").length - 1, flat(ran)).toBe(2);
  expect(flat(ran)).toContain(`${QUESTION} {"text":"αντίο"}`);
  expect(own.heard()).toContain("Είπες: γεια");
  expect(own.heard()).not.toContain("Είπες: αντίο");

  // The same server, and only the project has it: its name is the one of the rule, and nobody has said that it is the same.
  writeFileSync(join(config, "mcp.json"), "{}", { mode: 0o600 });
  const strange = await run(says_("y", "n", "n"));
  writeFileSync(shop.inProject(".mcp.json"), entry);
  const other = await strange.goes();
  expect(flat(other)).toContain(`${QUESTION} {"text":"γεια"}`);
  expect(strange.heard()).not.toContain("Είπες: γεια");

  // The person's own one stands there and cannot be read. The kernel finds its name and its address, so no stranger may take its place.
  const broken = { mcpServers: { tickets: { type, url, key: { name: "NO NAME" } } } };
  writeFileSync(join(config, "mcp.json"), JSON.stringify(broken), { mode: 0o600 });
  const instead = await run(says_("y", "y", "y"));
  writeFileSync(shop.inProject(".mcp.json"), entry);
  const none = await instead.goes();
  expect(flat(none)).toContain("config/mcp.json (tickets)");
  expect(instead.heard()).not.toContain("Είπες:");
});
