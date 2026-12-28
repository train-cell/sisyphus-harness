/** Which pictures go along with a request, and what the record has of them. */
import type { Message } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import {
  kept,
  MOST_PICTURE_BYTES,
  MOST_PICTURES,
  type Picture,
  picturesOf,
  sentOf,
  withoutOldest,
  withPictures,
} from "../../src/loop/pictures.ts";

const picture = (name: string, bytes = 10): Picture => ({
  ...{ handles: [name], mimeType: "image/png", width: 4, height: 3, bytes },
});
const result = (text: string, ...pictures: Picture[]): Message =>
  ({
    ...{ role: "toolResult", toolCallId: text, toolName: "read", isError: false, timestamp: 1 },
    ...{ content: [{ type: "text", text }], pictures },
  }) as Message;
const user = (content: string, ...pictures: Picture[]): Message =>
  ({ role: "user", content, timestamp: 1, pictures }) as Message;
const read = async (handles: readonly string[]) => Buffer.from(handles.join());
const names = (messages: readonly Message[]) =>
  [...sentOf(messages)].map(({ handles }) => handles.join());

it("puts the bytes beside the words of a result and of a message, and changes no message that is kept", async () => {
  const messages = [user("δες", picture("a")), result("shot", picture("b")), user("και;")];
  const before = JSON.stringify(messages);
  const sent = await withPictures(messages, true, read);
  const image = (name: string) => ({
    ...{ type: "image", mimeType: "image/png", data: Buffer.from(name).toString("base64") },
  });
  expect(sent.map(({ content }) => content)).toEqual([
    [{ type: "text", text: "δες" }, image("a")],
    [{ type: "text", text: "shot" }, image("b")],
    "και;",
  ]);
  expect(JSON.stringify(messages)).toBe(before);
  expect(sent[2]).toBe(messages[2]);
});

it("sends only the newest ones, and says of the others that they are not there", async () => {
  const many = Array.from({ length: MOST_PICTURES + 2 }, (_, nth) =>
    result(`shot ${nth}`, picture(`${nth}`)),
  );
  expect(names(many)).toEqual(["11", "10", "9", "8", "7", "6", "5", "4", "3", "2"]);
  const sent = await withPictures(many, true, read);
  expect(sent[1]?.content).toEqual([
    { type: "text", text: "shot 1" },
    { type: "text", text: "[The picture is not sent again. Read the file again to see it.]" },
  ]);
  expect(sent[2]?.content).toHaveLength(2);
  expect(sent[2]?.content[1]).toMatchObject({ type: "image" });
});

it("stops at the room that a request has, and lets no small old one pass a large newer one", () => {
  const half = Math.ceil(MOST_PICTURE_BYTES / 2);
  const messages = [
    result("1", picture("old", 1)),
    result("2", picture("large", half + 1)),
    result("3", picture("new", half)),
  ];
  expect(names(messages)).toEqual(["new"]);
});

it("shows a model that does not see where the picture was, and reads no byte for it", async () => {
  const nobody = async (): Promise<Buffer> => {
    throw new Error("nobody asked for it");
  };
  const [sent] = await withPictures([result("shot", picture("a"))], false, nobody);
  expect(sent?.content).toEqual([
    { type: "text", text: "shot" },
    { type: "text", text: "[The picture is not shown: this model gets none.]" },
  ]);
});

it("lets the oldest pictures leave for good, with a line where each one stood, and touches nothing else", async () => {
  const messages = [
    user("δες", picture("a")),
    result("shot", picture("b"), picture("c")),
    user("και;"),
    result("last", picture("d")),
  ];
  const before = JSON.stringify(messages);
  const fewer = withoutOldest(messages, 2);
  expect(names(fewer)).toEqual(["d", "c"]);
  const line = { type: "text", text: expect.stringMatching(/^\[A picture stood here\./u) };
  expect(fewer[0]).toMatchObject({ content: [{ type: "text", text: "δες" }, line] });
  expect(fewer[1]).toMatchObject({ content: [{ type: "text", text: "shot" }, line] });
  expect(fewer[2]).toBe(messages[2]);
  expect(fewer[3]).toBe(messages[3]);
  expect(JSON.stringify(messages)).toBe(before);
  // What goes out later is what went out right after it: the beginning of a request does not change again.
  expect(names(withoutOldest(fewer, 2))).toEqual(["d", "c"]);
  expect(withoutOldest(fewer, 2)[0]).toBe(fewer[0]);
  expect(names(withoutOldest(fewer, 0))).toEqual([]);
});

it("counts one that is not sent any more as gone too", () => {
  const many = Array.from({ length: MOST_PICTURES + 2 }, (_, nth) =>
    result(`shot ${nth}`, picture(`${nth}`)),
  );
  const fewer = withoutOldest(many, 3);
  expect(fewer.filter((message) => picturesOf(message).length > 0)).toHaveLength(3);
});

it("keeps what a tool shows, and a result without a picture has no word about it", async () => {
  const taken: Uint8Array[] = [];
  const keep = async (content: Uint8Array) => {
    taken.push(content);
    return ["handle"];
  };
  const shown = { content: Buffer.from("abc"), mimeType: "image/jpeg", width: 2, height: 1 };
  expect(await kept([shown], keep)).toEqual({
    pictures: [{ handles: ["handle"], mimeType: "image/jpeg", width: 2, height: 1, bytes: 3 }],
  });
  expect(taken).toEqual([Buffer.from("abc")]);
  expect(await kept([], keep)).toEqual({});
  expect(await kept(undefined, keep)).toEqual({});
  expect(picturesOf({ role: "user", content: "x", timestamp: 1 })).toEqual([]);
});
