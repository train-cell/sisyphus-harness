/**
 * `mcp signin` and `mcp signout`, and what a run does with a server at which the person has signed in (plan M8.2, H4, H12). The kernel is
 * the real one. The server, the place that gives its tokens and the browser of the person are played by the test on this computer.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeServers, overHttp } from "../../mcp/test/support/servers.ts";
import { type PlaceOptions, SignInPlace } from "../../mcp/test/support/sign-in-place.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Around, Said } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
const places: SignInPlace[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterEach(async () => {
  for (const place of places.splice(0)) await place.close();
  await closeReplays();
});
afterAll(async () => {
  await shop.close();
  await closeServers();
});

const flat = ({ screen }: Said): string => screen.replaceAll(/\s+/g, " ");

/** A server of the person that wants a sign-in, with real tools behind it. */
async function ticketsWith(options: PlaceOptions = {}, more = {}) {
  const behind = await overHttp();
  const place = await SignInPlace.open({ behind: behind.settings.url, ...options });
  places.push(place);
  mkdirSync(join(shop.at.home, "config"), { recursive: true });
  writeFileSync(
    join(shop.at.home, "config", "mcp.json"),
    JSON.stringify({ mcpServers: { tickets: { type: "http", url: place.url, ...more } } }),
  );
  return { place, behind };
}

// stands in: the person, who reads who takes part, says this, and signs in on the page whose address stands on the screen.
const person = (place: SignInPlace, says = "y"): Around => ({
  isTerminal: true,
  replies: [
    ["Sign in there?", says],
    [
      "waiting for you",
      (screen) => {
        const [address = ""] = /http:\S+\/authorize\?\S+/.exec(screen) ?? [];
        void place.signsIn(address);
        return "";
      },
    ],
  ],
});

const usesTheServer = () => [
  calls(call("c1", "tool_search"), args({ load: ["mcp__tickets__echo"] })),
  calls(call("c2", "mcp__tickets__echo"), args({ text: "γεια" })),
  says(text("Έτοιμο.")),
];
const yes: Around = {
  isTerminal: true,
  replies: Array.from({ length: 9 }, () => ["[y", "y"] as const),
};
const signedIn = async () => (await shop.at.system.call("mcp.sign_ins", {})).servers;

/** Every file of the home, for a look that a token is in none of them. */
function filesOf(folder: string): string {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
    .join("\n");
}

describe("a server that wants a sign-in", () => {
  it("is not there for a run until the person has signed in, and then no token is anywhere but in the kernel", async () => {
    const { place, behind } = await ticketsWith();
    await shop.scene(usesTheServer());
    const without = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(flat(without)).toContain(`wants you to sign in: ${BRAND.command} mcp signin tickets`);

    const said = await shop.cli(["mcp", "signin", "tickets"], person(place));
    expect(said.exit, flat(said)).toBe(0);
    for (const words of [
      `The server ${place.origin}`,
      `You sign in ${place.origin}`,
      "read, write",
    ])
      expect(flat(said)).toContain(words);
    expect(await signedIn()).toEqual([
      { server: "tickets", resource: place.url, issuer: place.origin, scope: "read write" },
    ]);
    expect(flat(await shop.cli(["mcp", "signin"]))).toContain(`tickets ${place.origin}`);

    const replay = await shop.scene(usesTheServer());
    const ran = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).not.toContain("wants you to sign in");
    // The yes is for more than a connection now.
    expect(flat(ran)).toContain("Connect to the MCP server tickets with your sign-in:");
    expect(flat(without)).toContain("Connect to the MCP server tickets:");
    expect(behind.log().some(({ method }) => method === "tools/call")).toBe(true);
    const heard = JSON.stringify(replay.player.requests);
    expect(heard).toContain("Είπες: γεια");
    const everywhere = [said.screen, ran.screen, heard, filesOf(shop.at.home), filesOf(shop.root)];
    for (const token of [...place.tokens, ...place.renews])
      expect(everywhere.some((words) => words.includes(token))).toBe(false);
  });

  it("goes on when the token has ended in the middle, and the person hears of it only when nobody renews it", async () => {
    const { place } = await ticketsWith();
    await shop.cli(["mcp", "signin", "tickets"], person(place));
    place.tokens.clear();
    const replay = await shop.scene(usesTheServer());
    const ran = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(JSON.stringify(replay.player.requests)).toContain("Είπες: γεια");
    expect(place.asked("/token")).toHaveLength(2);

    place.tokens.clear();
    place.renews.clear();
    await shop.scene([says(text("Δεν υπάρχει."))]);
    const over = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(flat(over)).toContain(`Sign in again: ${BRAND.command} mcp signin tickets`);
  });

  it("says when the rights of the sign-in are not enough, and counts at no other address of the same name", async () => {
    let isEnough = true;
    const { place } = await ticketsWith({
      first: (path, response) => {
        if (isEnough || path !== "/mcp") return false;
        const why = 'Bearer error="insufficient_scope", scope="admin"';
        response.writeHead(403, { "www-authenticate": why }).end();
        return true;
      },
    });
    await shop.cli(["mcp", "signin", "tickets"], person(place));
    isEnough = false;
    await shop.scene([says(text("Δεν γίνεται."))]);
    const less = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(flat(less)).toContain("your sign-in at tickets does not have the right to this.");

    const { place: other } = await ticketsWith();
    await shop.scene([says(text("Δεν γίνεται."))]);
    const there = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(flat(there)).toContain("wants you to sign in");
    expect(other.asked("/mcp").every(({ headers }) => headers.authorization === undefined)).toBe(
      true,
    );
  });

  it("is forgotten with mcp signout, once", async () => {
    const { place } = await ticketsWith();
    await shop.cli(["mcp", "signin", "tickets"], person(place));
    const out = await shop.cli(["mcp", "signout", "tickets"]);
    expect(out).toMatchObject({ exit: 0, out: "✓ the sign-in at tickets is gone\n" });
    expect(await signedIn()).toEqual([]);
    expect((await shop.cli(["mcp", "signout", "tickets"])).exit).toBe(2);
    await shop.scene([says(text("Δεν υπάρχει."))]);
    const ran = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(flat(ran)).toContain("wants you to sign in");
  });

  it("does not get the headers of its file with the sign-in, and the person hears that", async () => {
    const { place, behind } = await ticketsWith({}, { headers: { "X-Region": "Attica" } });
    await shop.cli(["mcp", "signin", "tickets"], person(place));
    await shop.scene(usesTheServer());
    const ran = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(flat(ran)).toContain("the headers of the server tickets in its file do not go along");
    expect(behind.log().some(({ headers }) => headers?.["x-region"] !== undefined)).toBe(false);
  });
});

describe("mcp signin", () => {
  it("takes the name and the rights from the file of the server, and the words of the person before them", async () => {
    const oauth = { clientId: "known-there", scope: "read" };
    const { place } = await ticketsWith({ says: { registration_endpoint: undefined } }, { oauth });
    const said = await shop.cli(["mcp", "signin", "tickets"], person(place));
    expect(said.exit, flat(said)).toBe(0);
    await shop.cli(["mcp", "signin", "tickets", "--scope", "write"], person(place));
    const asked = place
      .asked("/token")
      .map(({ body }) => new URLSearchParams(body).get("client_id"));
    expect(asked).toEqual(["known-there", "known-there"]);
    expect(place.scopes).toEqual(["read", "write"]);
  });

  it("tells nobody anything when the person says no, and keeps nothing when the page says no", async () => {
    const { place } = await ticketsWith();
    const no = await shop.cli(["mcp", "signin", "tickets"], person(place, "n"));
    expect(no.exit).not.toBe(0);
    expect(place.asked("/register")).toEqual([]);

    const refuses = await ticketsWith({
      answers: (query) =>
        new URLSearchParams({
          ...{ state: query.get("state") ?? "", iss: query.get("iss") ?? "" },
          ...{ error: "access_denied", error_description: "Call this number now" },
        }),
    });
    const said = await shop.cli(["mcp", "signin", "tickets"], person(refuses.place));
    expect(said.exit).not.toBe(0);
    expect(flat(said)).toContain("the page has said no");
    expect(flat(said)).not.toContain("number");
    const { url } = refuses.place;
    expect((await signedIn()).some(({ resource }) => resource === url)).toBe(false);
  });

  it.each<[string, string[], Around, string]>([
    ["for a name that no server has", ["nobody"], { isTerminal: true }, "no MCP server"],
    ["where nobody sits", ["tickets"], {}, "needs you at a terminal"],
    ["for a port that is none", ["tickets", "--port", "70000"], { isTerminal: true }, "--port"],
  ])("says what is wrong %s", async (_, words, around, why) => {
    await ticketsWith();
    const said = await shop.cli(["mcp", "signin", ...words], around);
    expect(said.exit).not.toBe(0);
    expect(flat(said)).toContain(why);
  });
});
