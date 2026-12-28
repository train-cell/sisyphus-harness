/**
 * The tool that a person asks for on the page of the gaps (plan §10.7, Appendix C): the same work as the command `grow`, one at a time, beside
 * the page. The model of the person writes it. One that is paid or not on this computer needs a yes that only the terminal can take.
 */
import type { Growing, GrowthWish, Site } from "@harness/bff";
import { type Done, type Wish as GrowthOf, make, writerOf } from "../grow/making.ts";
import { growWords } from "../grow/words.ts";
import { everySignInALine } from "../show/signs.ts";
import { YesNeeded } from "../work/ask-alone.ts";

/** The engine tells a handful of steps. More than this is no page any more. */
const MOST_STEPS = 50;

export type Make = (
  wish: GrowthWish,
  signal: AbortSignal,
  onStep: (step: string) => void,
) => Promise<Done>;

export const makeFor =
  (appHome: string, env: GrowthOf["env"]): Make =>
  async ({ capability, language, is_new }, signal, onStep) =>
    make({
      ...{ appHome, env, language, signal, onStep, isNew: is_new },
      writer: await writerOf({}, appHome, signal),
      words: capability === "" ? [] : [capability],
    });

export function growSiteOf(
  begin: Make,
): Required<Pick<Site, "growing" | "grow" | "stopGrowing">> & { close(): Promise<void> } {
  let shown: Growing | null = null;
  let work: { readonly stop: AbortController; readonly end: Promise<void> } | null = null;

  const grow = (wish: GrowthWish): Growing => {
    if (work !== null && shown !== null) return shown;
    const { capability, language } = wish;
    const stop = new AbortController();
    let now: Growing = {
      ...{ capability, state: "works", steps: [], said: null, candidate_id: null },
      is_found: false,
    };
    shown = now;
    const tell = (more: Partial<Growing>) => {
      now = { ...now, ...more };
      shown = now;
    };
    const onStep = (step: string) => tell({ steps: [...now.steps, step].slice(-MOST_STEPS) });
    const end = begin(wish, stop.signal, onStep)
      .then((done) => tell(endOf(done, language)))
      .catch((error: unknown) => {
        const said = everySignInALine(whyOf(error, language));
        tell({ state: stop.signal.aborted ? "stopped" : "failed", said });
      })
      .finally(() => {
        work = null;
      });
    work = { stop, end };
    return now;
  };
  const stopGrowing = async (): Promise<Growing | null> => {
    work?.stop.abort();
    await work?.end;
    return shown;
  };
  return {
    growing: () => shown,
    grow,
    stopGrowing,
    // The engine ends with the page. What it has kept is there for the next time.
    close: async () => {
      await stopGrowing();
    },
  };
}

function whyOf(error: unknown, language: GrowthWish["language"]): string {
  if (error instanceof YesNeeded) return growWords(language).yesAtTerminal(error.model);
  return error instanceof Error ? error.message : String(error);
}

function endOf(done: Done, language: GrowthWish["language"]): Partial<Growing> {
  const words = growWords(language);
  if (done.outcome === "staged") {
    const said = `${everySignInALine(done.change)} ${words.checked(done.kit)}`;
    return { state: "made", said, candidate_id: done.candidate_id };
  }
  const why = everySignInALine(done.why).replace(/[.:]$/, "");
  return { state: "nothing", said: words.nothing(why), is_found: done.found !== null };
}
