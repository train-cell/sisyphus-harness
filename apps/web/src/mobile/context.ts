/** What every screen of the phone needs: the words in the chosen language, how the phone stands, and a way to say that it is withdrawn. */
import { createContext, useContext } from "react";
import type { Words } from "./words.ts";

export type Language = "en" | "el";

/** Why the page asks for a code again: the server said that the device is withdrawn, or nobody answered. */
export type WhyKey = "signedOut" | "unreachable";

/** The line to the server: it answers, it has not answered for a while, or it has not answered for long enough to call it off. */
export type Link = "online" | "reconnecting" | "offline";

export interface Ctx {
  readonly words: Words;
  readonly language: Language;
  readonly setLanguage: (language: Language) => void;
  /** The phone is not paired any more, or its session ended. The page forgets its token and says why. */
  readonly withdrawn: (why?: WhyKey) => void;
  readonly link: Link;
  /** Said by every read of the server: it answered, or it did not. */
  readonly reportLink: (answered: boolean) => void;
  /** Whether the owner lets this phone answer for them now. Null until the server has said it. */
  readonly acts: boolean | null;
}

export const Context = createContext<Ctx | null>(null);

export function useLive(): Ctx {
  const found = useContext(Context);
  if (found === null) throw new Error("the phone page has no words yet");
  return found;
}

/** A moment as the person of this phone reads it. */
export const timeIn = (language: Language, utc: string): string =>
  new Date(utc).toLocaleString(language === "el" ? "el-GR" : "en-GB");
