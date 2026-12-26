/** What every screen of the phone needs: the words in the chosen language, and a way to say that the phone is withdrawn. */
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
}

export const Context = createContext<Ctx | null>(null);

export function useLive(): Ctx {
  const found = useContext(Context);
  if (found === null) throw new Error("the phone page has no words yet");
  return found;
}
