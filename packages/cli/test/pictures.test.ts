/** A picture of the project in a run: a model that sees gets it beside the words, and no other one does. The command line and the kernel are real. */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeRawServers, rawServer, type Seen } from "../../runtime/test/support/raw-server.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import {
  added,
  begun,
  bodyOf,
  callOf,
  done,
  over,
  type ResponseEvent,
  responsesSse,
  whole,
  words,
} from "../../runtime/test/support/responses-server.ts";
import { writePng } from "../../tools/src/files/picture/png.ts";
import { eventsOf } from "./support/record.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterEach(closeRawServers);
afterAll(() => shop.close());

type Scene = Awaited<ReturnType<Workshop["scene"]>>;

const shot = (width = 40, height = 30) =>
  writePng({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
const heard = (server: Scene) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));
const reading = (path: string) => calls(call("c1", "read"), args({ path }));

describe("a picture of the project", () => {
  it("is seen by a model that sees, in every later request too, and the record has only its name", async () => {
    const server = await shop.scene([
      reading("shot.png"),
      calls(call("c2", "read"), args({ path: "a.txt" })),
      says(text("Είναι άσπρο.")),
    ]);
    shop.sees(2_000);
    writeFileSync(shop.inProject("shot.png"), shot(3_136, 200));
    const said = await shop.cli(["run", "Τι δείχνει το shot.png;", "--json"]);
    expect(said.exit, said.err).toBe(0);
    const [first = "", second = "", third = ""] = heard(server);
    expect(first).not.toContain("[image]");
    const told =
      "shot.png: a picture, 1568 × 100 points, 3136 × 200 in the file. You see it beside these words.";
    expect(second).toContain(told);
    expect(second.split("[image]")).toHaveLength(2);
    expect(third.split("[image]")).toHaveLength(2);
    // A run that is shown later has the words and no bytes.
    const shown = await shop.cli(["inspect", "--json"]);
    expect(shown.out).not.toContain("iVBOR");
    // Its record says which results have a picture to show, so nobody reads every message for it.
    const listed = (await shop.cli(["history", "--json"])).json() as { runs: { run_id: string }[] };
    const events = await eventsOf(shop, listed.runs[0]?.run_id ?? "");
    const read = events.filter(({ tool, message }) => tool === "read" && message !== undefined);
    expect(read.map(({ pictures }) => pictures)).toEqual([1, undefined]);
  });

  it("goes to /v1/responses as its own kind of part: in the result of the tool, and in the words of the person", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const step = (...events: ResponseEvent[]) => ({
      body: responsesSse([begun, ...events, over("completed")]),
    });
    const name = '{"path":"shot.png"}';
    const steps = [
      step(added(0, callOf(1)), whole(0, name), done(0, callOf(1, name))),
      step(...words(0, "Είναι άσπρο.")),
      step(...words(0, "Άσπρο.")),
    ];
    // A run asks first who the server is, and that is no question for the model.
    const isAsked = ({ url }: Seen) => url === "/v1/responses";
    const server = await rawServer((seen) =>
      isAsked(seen) ? (steps.shift() ?? { status: 500, body: "" }) : { status: 404, body: "" },
    );
    const seeing = { id: "m", context_window: 128_000, most_tokens_per_picture: 2_000 };
    const provider = { id: "far", dialect: "openai-responses", base_url: `${server.url}/v1` };
    shop.models({ default: "far/m", providers: [{ ...provider, models: [seeing] }] });
    writeFileSync(shop.inProject("shot.png"), shot());
    for (const goal of ["Τι δείχνει το shot.png;", "Τι δείχνει το @shot.png"]) {
      const said = await shop.cli(["run", goal]);
      expect(said.exit, said.err).toBe(0);
    }
    const [first, second, third] = server.seen.filter(isAsked).map((seen) => bodyOf(seen).input);
    expect(JSON.stringify(first)).not.toContain("input_image");
    const picture = {
      type: "input_image",
      detail: "auto",
      image_url: expect.stringMatching(/^data:image\/png;base64,iVBOR/),
    };
    expect(second?.find(({ type }) => type === "function_call_output")).toMatchObject({
      call_id: "call_1",
      output: [{ type: "input_text", text: expect.stringContaining("40 × 30 points") }, picture],
    });
    const asked = third?.filter(({ role }) => role === "user").at(-1);
    expect(asked?.content).toContainEqual(picture);
  });

  it("is not given to a model of which nobody has said that it sees, and the model hears why", async () => {
    const server = await shop.scene([reading("shot.png"), says(text("Δεν το βλέπω."))]);
    writeFileSync(shop.inProject("shot.png"), shot());
    const said = await shop.cli(["run", "Τι δείχνει το shot.png;"]);
    expect(said.exit, said.err).toBe(0);
    const [, second = ""] = heard(server);
    expect(second).toContain("ERR_PICTURE_UNSEEN: this model gets no pictures.");
    expect(second).not.toContain("[image]");
  });

  it("goes along with the words when the person names it with @", async () => {
    const server = await shop.scene([says(text("Άσπρο.")), says(text("Δεν βλέπω."))]);
    shop.sees(2_000);
    writeFileSync(shop.inProject("shot.png"), shot());
    const said = await shop.cli(["run", "Τι δείχνει το @shot.png"]);
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toMatch(/· attached shot\.png \(a picture\), about 2,\d{3} tokens/);
    const [first = ""] = heard(server);
    expect(first).toContain("Attached by the person");
    expect(first).toContain("shot.png: a picture, 40 × 30 points.");
    expect(first).toContain("[image]");
    shop.sees(null);
    const other = await shop.cli(["run", "Τι δείχνει το @shot.png"]);
    expect(other.err).toContain("shot.png by its name only: this model gets no pictures");
    expect(heard(server)[1]).not.toContain("[image]");
  });

  it("is not sent again after another model has taken the conversation that gets none", async () => {
    const server = await shop.scene([
      reading("shot.png"),
      says(text("Είναι άσπρο.")),
      says(text("Δεν το βλέπω πια.")),
    ]);
    shop.sees(2_000);
    writeFileSync(shop.inProject("shot.png"), shot());
    expect((await shop.cli(["run", "Τι δείχνει το shot.png;"])).exit).toBe(0);
    shop.sees(null);
    const said = await shop.cli(["run", "--continue", "Και τώρα;"]);
    expect(said.exit, said.err).toBe(0);
    const last = heard(server).at(-1) ?? "";
    expect(last).toContain("[The picture is not shown: this model gets none.]");
    expect(last).not.toContain("[image]");
  });

  it("is told to a model that gets none as something that no other way brings", async () => {
    const server = await shop.scene([reading("shot.png"), says(text("Δεν μπορώ να το δω."))]);
    writeFileSync(shop.inProject("shot.png"), shot());
    expect((await shop.cli(["run", "Τι δείχνει το shot.png;"])).exit).toBe(0);
    const last = heard(server).at(-1) ?? "";
    expect(last).toContain("ERR_PICTURE_UNSEEN");
    expect(last).toContain("No command shows it to you either: say that you cannot see it");
  });

  it("that is damaged, of another kind or closed by a rule is refused in words", async () => {
    const server = await shop.scene([
      reading("a.png"),
      reading("b.webp"),
      reading(".env.png"),
      says(text("Κρίμα.")),
    ]);
    shop.sees(2_000);
    writeFileSync(shop.inProject("a.png"), "no picture");
    writeFileSync(shop.inProject("b.webp"), "RIFF");
    writeFileSync(shop.inProject(".env.png"), shot());
    expect((await shop.cli(["run", "Δες τες"])).exit).toBe(0);
    const last = heard(server).at(-1) ?? "";
    expect(last).toContain("ERR_PICTURE: this picture cannot be shown: it is no PNG and no JPEG.");
    expect(last).toContain("sips -s format png");
    expect(last).toContain("ERR_DENIED");
    expect(last).not.toContain("[image]");
  });
});
