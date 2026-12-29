/**
 * Pictures that a person puts into a message field, for the Studio and the phone: pasted, dropped or chosen. The server looks at each one, makes it
 * anew and gives it an ID, and only that goes with the message. They are kept apart from the field as its words are (`ui/draft.ts`), so another tab
 * loses none.
 */
import { type GivenPicture, MOST_GIVEN_BYTES, MOST_GIVEN_PICTURES } from "@harness/bff/wire";
import {
  type ClipboardEvent,
  type DragEvent,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { endsWithSession } from "../ui/begun.ts";

/** What the field takes. The server looks at the bytes themselves. */
export const KINDS = ["image/png", "image/jpeg"];
/** The small look of it, in points of the screen of a phone. */
const LOOK_HEIGHT = 96;
/** A large picture over a slow line, and its making, take longer than other answers. */
export const PICTURE_MS = 100_000;

export interface Put extends GivenPicture {
  /** Null: this browser cannot draw it. */
  readonly look: ImageBitmap | null;
}
export type PutFault = "kind" | "large" | "many" | "unseen" | "unread" | "later" | "failed";
const FAULTS: Readonly<Record<string, PutFault>> = {
  ERR_PICTURE_UNSEEN: "unseen",
  ERR_PICTURE: "unread",
  ERR_TOO_LARGE: "large",
  ERR_TOO_MANY: "later",
};

/** Sends the picture in base64, in the way of its page. */
export type AskPicture = (picture: string) => Promise<GivenPicture>;

interface Field {
  readonly all: readonly Put[];
  readonly making: number;
  readonly fault: PutFault | null;
}
const EMPTY: Field = { all: [], making: 0, fault: null };
const fields = new Map<string, Field>();
const listeners = new Set<() => void>();
const now = (place: string): Field => fields.get(place) ?? EMPTY;

function change(place: string, next: Partial<Field>): void {
  fields.set(place, { ...now(place), ...next });
  for (const tell of listeners) tell();
}
const listen = (tell: () => void) => {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
};

/** One after the other: the server makes one of a session at a time. */
let last: Promise<unknown> = Promise.resolve();
/** Counts the sessions that have ended on this page. */
let ended = 0;

// Also one that is still on its way belongs to whoever has left, and the next person does not wait for it.
endsWithSession(() => {
  ended += 1;
  last = Promise.resolve();
  for (const { all } of fields.values()) for (const { look } of all) look?.close();
  fields.clear();
  for (const tell of listeners) tell();
});

export interface Pictures {
  readonly all: readonly Put[];
  readonly ids: readonly string[];
  readonly isMaking: boolean;
  readonly fault: PutFault | null;
  readonly add: (files: readonly File[]) => void;
  /** Without them. What was put in meanwhile stays. */
  readonly take: (ids: readonly string[]) => void;
}

/** `place`: the message for which they are, as for its words. */
export function usePictures(place: string, ask: AskPicture): Pictures {
  const { all, making, fault } = useSyncExternalStore(listen, () => now(place));
  const add = (files: readonly File[]): void => {
    if (files.length === 0) return;
    const session = ended;
    const isMine = () => session === ended;
    change(place, { fault: null, making: now(place).making + 1 });
    last = last.then(async () => {
      let why: PutFault | null = null;
      for (const file of files) why = (await put(place, file, ask, isMine)) ?? why;
      if (!isMine()) return;
      change(place, { making: now(place).making - 1, ...(why === null ? {} : { fault: why }) });
    });
  };
  const take = (ids: readonly string[]): void => {
    const { all: before } = now(place);
    for (const one of before) if (ids.includes(one.id)) one.look?.close();
    change(place, { all: before.filter(({ id }) => !ids.includes(id)), fault: null });
  };
  return { all, ids: all.map(({ id }) => id), isMaking: making > 0, fault, add, take };
}

/** Null: it is there. What the page can say itself is not sent. */
async function put(
  place: string,
  file: File,
  ask: AskPicture,
  isMine: () => boolean,
): Promise<PutFault | null> {
  if (now(place).all.length >= MOST_GIVEN_PICTURES) return "many";
  if (!KINDS.includes(file.type)) return "kind";
  if (file.size > MOST_GIVEN_BYTES) return "large";
  try {
    const letters = await lettersOf(file);
    // It would go out in the name of whoever has signed in meanwhile.
    if (!isMine()) return null;
    const given = await ask(letters);
    const look = await lookOf(file);
    // Only now: another one can have been taken out meanwhile, and must not come back.
    const { all } = now(place);
    // The same picture once more is the same one.
    if (isMine() && !all.some(({ id }) => id === given.id))
      change(place, { all: [...all, { ...given, look }] });
    else look?.close();
    return null;
  } catch (error) {
    return FAULTS[(error as { code?: string }).code ?? ""] ?? "failed";
  }
}

const lettersOf = (file: File): Promise<string> =>
  new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(file);
  });

async function lookOf(file: File): Promise<ImageBitmap | null> {
  try {
    return await createImageBitmap(file, { resizeHeight: LOOK_HEIGHT, resizeQuality: "medium" });
  } catch {
    // intentionally ignored: the picture goes along all the same, and its size stands there
    return null;
  }
}

const hasFiles = (from: DataTransfer): boolean => from.types.includes("Files");

/** What a field does with pictures that come from outside. `isOver`: one is held over it now. */
export function useIncoming(add: Pictures["add"]) {
  const [isOver, setOver] = useState(false);
  // A picture that falls beside the field would open in the place of the page, with everything that is written there.
  useEffect(() => {
    const keep = (event: globalThis.DragEvent): void => {
      if (event.defaultPrevented || event.dataTransfer === null || !hasFiles(event.dataTransfer))
        return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", keep);
    window.addEventListener("drop", keep);
    return () => {
      window.removeEventListener("dragover", keep);
      window.removeEventListener("drop", keep);
    };
  }, []);
  return {
    isOver,
    onPaste: (event: ClipboardEvent): void => {
      const from = event.clipboardData;
      const files = [...from.files].filter(({ type }) => type.startsWith("image/"));
      // A program that copies words can lay a picture of them beside. Then the words are meant.
      if (files.length === 0 || from.getData("text/plain") !== "") return;
      event.preventDefault();
      add(files);
    },
    drop: {
      onDragOver: (event: DragEvent): void => {
        if (!hasFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      },
      onDragLeave: (event: DragEvent): void => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event: DragEvent): void => {
        if (!hasFiles(event.dataTransfer)) return;
        event.preventDefault();
        setOver(false);
        add([...event.dataTransfer.files]);
      },
    },
  };
}
