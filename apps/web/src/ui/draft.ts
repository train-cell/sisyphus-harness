/**
 * What a person has typed and not sent. It is kept apart from its field: the field goes away with another tab, another pane or a narrower
 * window, and the words must not. Closing the page forgets them, and so does the end of the session.
 */
import { create } from "zustand";
import { endsWithSession } from "./begun.ts";

interface Drafts {
  readonly of: Readonly<Record<string, string>>;
  readonly write: (place: string, text: string) => void;
}

const useDrafts = create<Drafts>()((set) => ({
  of: {},
  write: (place, text) =>
    set(({ of: { [place]: _, ...others } }) => ({
      of: text === "" ? others : { ...others, [place]: text },
    })),
}));

endsWithSession(() => useDrafts.setState({ of: {} }));

export interface Draft {
  readonly text: string;
  readonly write: (text: string) => void;
  /** These words have arrived. What was typed after them in the meantime stays. */
  readonly sent: (words: string) => void;
}

/** `place`: what the words are for. Two fields with the same place show the same words. */
export function useDraft(place: string): Draft {
  const text = useDrafts(({ of }) => of[place] ?? "");
  const write = useDrafts((drafts) => drafts.write);
  return {
    text,
    write: (next) => write(place, next),
    sent: (words) => {
      const now = useDrafts.getState().of[place] ?? "";
      if (now.startsWith(words)) write(place, now.slice(words.length).trimStart());
    },
  };
}

/** The goal of the next run. Comments on files go into it from another page. */
export const TASK = "task";
