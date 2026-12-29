/**
 * Pictures in a conversation. A message names them, and their bytes lie in the store of the kernel, so the record, a compaction and the search
 * have only words. The bytes are laid beside the words right before a request, for a model that sees, and for the newest pictures only.
 */
import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";

/** A picture that is kept. */
export interface Picture {
  readonly handles: readonly string[];
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  /** The length of the file. */
  readonly bytes: number;
}

/** A picture that a tool shows, before anybody has kept it. */
export interface ShownPicture {
  readonly content: Uint8Array;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
}

/** Keeps what was shown. The answer is the member of a message that names it, and nothing when there is no picture. */
export async function kept(
  shown: readonly ShownPicture[] | undefined,
  keep: (content: Uint8Array) => Promise<readonly string[]>,
): Promise<{ readonly pictures?: readonly Picture[] }> {
  const pictures: Picture[] = [];
  for (const { content, mimeType, width, height } of shown ?? [])
    pictures.push({ handles: await keep(content), mimeType, width, height, bytes: content.length });
  return pictures.length === 0 ? {} : { pictures };
}

/** A request to a service takes this many at most, so that a long conversation does not carry each of them for ever. */
export const MOST_PICTURES = 10;
/** The kernel takes a request of 4 MiB, and there a picture is written in letters, four for three bytes. */
export const MOST_PICTURE_BYTES = 2_000_000;

const NOT_SEEN = "[The picture is not shown: this model gets none.]";
const NOT_AGAIN = "[The picture is not sent again. Read the file again to see it.]";

const LEFT =
  "[A picture stood here. It has left the conversation, because the request was too large. Read the file again to see it.]";

type WithPictures = Message & { readonly pictures?: readonly Picture[] };

export const picturesOf = (message: Message): readonly Picture[] =>
  (message as WithPictures).pictures ?? [];

/** The newest pictures, as many as go along with one request. */
export function sentOf(messages: readonly Message[]): ReadonlySet<Picture> {
  const sent = new Set<Picture>();
  let left = MOST_PICTURE_BYTES;
  for (const message of messages.toReversed()) {
    for (const picture of picturesOf(message).toReversed()) {
      left -= picture.bytes;
      if (sent.size === MOST_PICTURES || left < 0) return sent;
      sent.add(picture);
    }
  }
  return sent;
}

/**
 * The conversation with only so many of the newest pictures. Where another one stood there is a line, and all words stay. A message without a
 * picture that leaves is the same object, so its bytes are the same too.
 */
export function withoutOldest(messages: readonly Message[], keep: number): Message[] {
  let left = keep;
  const fewer = messages.toReversed().map((message) => {
    const pictures = picturesOf(message);
    const stay = left === 0 ? [] : pictures.slice(-left);
    left -= stay.length;
    if (stay.length === pictures.length) return message;
    const lines = Array.from(
      { length: pictures.length - stay.length },
      (): TextContent => ({
        ...{ type: "text", text: LEFT },
      }),
    );
    const { pictures: _all, ...rest } = beside(message, lines) as WithPictures;
    return { ...rest, ...(stay.length === 0 ? {} : { pictures: stay }) } as Message;
  });
  return fewer.toReversed();
}

/** A conversation out of which pictures have left. */
export interface Fewer {
  readonly messages: Message[];
  readonly left: number;
}

/** The newer half of the pictures that go along, so that a conversation with many does not begin in another way at each request. Null without one. */
export function fewerPictures(messages: readonly Message[]): Fewer | null {
  const { size } = sentOf(messages);
  if (size === 0) return null;
  const keep = Math.floor(size / 2);
  return { messages: withoutOldest(messages, keep), left: size - keep };
}

type Reads = (handles: readonly string[]) => Promise<Buffer>;

/** The conversation as it goes out. Without pictures it is the same one. */
export async function withPictures(
  messages: readonly Message[],
  sees: boolean,
  read: Reads,
): Promise<Message[]> {
  const sent = sees ? sentOf(messages) : new Set<Picture>();
  const done: Message[] = [];
  for (const message of messages) {
    const pictures = picturesOf(message);
    if (pictures.length === 0) {
      done.push(message);
      continue;
    }
    const parts: (TextContent | ImageContent)[] = [];
    for (const picture of pictures) {
      if (sent.has(picture)) {
        const data = (await read(picture.handles)).toString("base64");
        parts.push({ type: "image", data, mimeType: picture.mimeType });
      } else parts.push({ type: "text", text: sees ? NOT_AGAIN : NOT_SEEN });
    }
    done.push(beside(message, parts));
  }
  return done;
}

function beside(message: Message, parts: readonly (TextContent | ImageContent)[]): Message {
  if (message.role !== "user" && message.role !== "toolResult") return message;
  const { content } = message;
  const words: readonly (TextContent | ImageContent)[] =
    typeof content === "string" ? [{ type: "text", text: content }] : content;
  return { ...message, content: [...words, ...parts] } as Message;
}
