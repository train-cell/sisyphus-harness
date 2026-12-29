/**
 * The persona (`SOUL.md` in the home, plan §14 and the order of M7.5 step 4): the text about tone and address that a run of the person reads
 * once, when it starts. The page shows the count in tokens as a run makes it, what changes before a save, and keeps the version before so
 * that the person can go back to it.
 */

import type { SiteSoul } from "@harness/bff/wire";
import { useEffect, useState } from "react";
import GREEK from "../../../../../defaults/persona/SOUL.el.md?raw";
import ENGLISH from "../../../../../defaults/persona/SOUL.md?raw";
import { useChange } from "../../api/change.ts";
import { ApiFailed, change } from "../../api/client.ts";
import { useRead, useReadAgain } from "../../api/read.ts";
import { useOver } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { TextArea } from "../../ui/fields.tsx";
import { useLayout } from "../../ui/layout.ts";
import { Loaded, Redacted } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, State } from "../../ui/parts.tsx";
import { exposedInText } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { useSettingsWords } from "./words.ts";

/** A text to begin with. It comes with the program, and it is nobody's persona before the person saves it (D283). */
const READY = { en: ENGLISH, el: GREEK };

/** The persona as the server gives it: without the stored secrets that stand in it, and it says so. */
type Soul = SiteSoul & { readonly redacted?: boolean };
type Answer = {
  readonly kind: "counted" | "estimated";
  readonly tokens: number;
  readonly limit: number;
};
/** The count of one text. What it says of another text is not shown. */
type Count = {
  readonly of: string;
  /** `too_long`: more than the server takes at all, so nobody has counted it. */
  readonly found: Answer | { readonly kind: "failed" } | { readonly kind: "too_long" };
};
type Write = { readonly text: string; readonly expected_revision: string | null };

/** The lines that are the same at the start and at the end are kept out; what is between them is the change. */
function changedLines(before: string, after: string): { removed: string[]; added: string[] } {
  const was = before.split("\n");
  const now = after.split("\n");
  let start = 0;
  while (start < was.length && start < now.length && was[start] === now[start]) start += 1;
  let endWas = was.length;
  let endNow = now.length;
  while (endWas > start && endNow > start && was[endWas - 1] === now[endNow - 1]) {
    endWas -= 1;
    endNow -= 1;
  }
  return { removed: was.slice(start, endWas), added: now.slice(start, endNow) };
}

export default function PersonaPage(_: PageProps) {
  const words = useSettingsWords();
  const found = useRead<Soul>("/soul");
  return (
    <Page title={words.persona.title} about={words.persona.about}>
      <Loaded found={found}>{(view) => <Editor view={view} />}</Loaded>
    </Page>
  );
}

function Editor({ view }: { view: Soul }) {
  const words = useSettingsWords();
  const shared = useWords();
  const language = useLayout(({ language }) => language);
  // The numbers are written as the language writes them: 1,000 in English, 1.000 in Greek.
  const numberOf = (value: number): string => new Intl.NumberFormat(language).format(value);
  const readAgain = useReadAgain();
  const [draft, setDraft] = useState(view.text);
  // The text that was in force when the draft was last the same as it.
  const [base, setBase] = useState(view.text);
  const [said, setSaid] = useState("");
  const [latest, setLatest] = useState<Count | null>(null);
  const [tries, setTries] = useState(0);
  const [failure, setFailure] = useState<unknown>(null);
  useOver(failure);

  // Another window can save too. A draft that nobody has touched follows the text in force, and words that somebody has typed stay.
  if (base !== view.text) {
    setBase(view.text);
    if (draft === base) setDraft(view.text);
  }

  // The count is asked a moment after the last letter, and only for the text that is on the page now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tries` asks again for the same text
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      change<Answer>("POST", "/soul/count", { text: draft })
        .then((found) => {
          if (alive) setLatest({ of: draft, found });
        })
        .catch((error: unknown) => {
          if (!alive) return;
          const isTooLong = error instanceof ApiFailed && error.status === 400;
          setLatest({ of: draft, found: { kind: isTooLong ? "too_long" : "failed" } });
          setFailure(error);
        });
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [draft, tries]);

  const save = useChange<Write, unknown>({
    method: "PUT",
    path: "/soul",
    touches: ["/soul"],
    onDone: () => setSaid(words.persona.saved),
  });
  const back = useChange<Write, unknown>({
    method: "PUT",
    path: "/soul",
    touches: ["/soul"],
    onDone: () => setSaid(words.persona.wentBack),
  });

  const count = latest?.of === draft ? latest.found : null;
  const isOver =
    count !== null &&
    (count.kind === "too_long" || (count.kind !== "failed" && count.tokens > count.limit));
  const countText = (one: Count["found"] | null): string => {
    if (one === null) return words.persona.counting;
    if (one.kind === "failed") return words.persona.countNone;
    if (one.kind === "too_long") return words.persona.tooLong;
    const say = isOver ? words.persona.over : words.persona.count;
    return say(numberOf(one.tokens), numberOf(one.limit));
  };
  const diff = changedLines(view.text, draft);
  const isSame = view.text === draft;
  const body: Write = { text: draft, expected_revision: view.revision };

  return (
    <div className="space-y-6">
      {view.redacted === true && <Redacted />}
      {view.text === "" && <p className="text-secondary">{words.persona.none}</p>}
      {view.text === "" && draft === "" && (
        <div className="space-y-2">
          <Button
            onClick={() => {
              setSaid("");
              setDraft(READY[language]);
            }}
          >
            {words.persona.ready}
          </Button>
          <p className="text-sm text-muted">{words.persona.readyAbout}</p>
        </div>
      )}
      <Part title={words.persona.editTitle}>
        <div className="space-y-2">
          <TextArea
            label={words.persona.text}
            hint={words.persona.textHint}
            value={draft}
            rows={10}
            onChange={(next) => {
              setSaid("");
              setDraft(next);
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <p
              className={isOver ? "font-medium text-fail" : "text-sm text-secondary"}
              aria-live="polite"
            >
              {countText(count)}
            </p>
            {count?.kind === "failed" && (
              <Button isSmall sign="again" onClick={() => setTries(tries + 1)}>
                {shared.again}
              </Button>
            )}
          </div>
          {count?.kind === "estimated" && draft.trim() !== "" && (
            <p className="text-sm text-muted">{words.persona.countEstimate}</p>
          )}
          <p className="text-secondary">{words.persona.readsNote}</p>
        </div>
      </Part>
      <Part title={words.persona.diffTitle}>
        {isSame ? (
          <p>{words.persona.diffNone}</p>
        ) : (
          <div className="space-y-3">
            {diff.removed.length > 0 && (
              <Lines name={words.persona.removed} lines={diff.removed} mark="−" />
            )}
            {diff.added.length > 0 && (
              <Lines name={words.persona.added} lines={diff.added} mark="+" />
            )}
          </div>
        )}
      </Part>
      <div className="flex flex-wrap items-start gap-3">
        {isOver || isSame || count?.kind === "failed" ? null : (
          <ConsequenceButton
            change={save}
            body={body}
            look="main"
            title={words.persona.saveTitle}
            about={words.persona.saveAbout}
            yes={words.persona.saveYes}
          >
            {words.persona.save}
          </ConsequenceButton>
        )}
        {view.previous !== null && (
          <ConsequenceButton
            change={back}
            body={{ text: view.previous, expected_revision: view.revision }}
            look="quiet"
            title={words.persona.backTitle}
            about={words.persona.backAbout}
            yes={words.persona.backYes}
          >
            {words.persona.back}
          </ConsequenceButton>
        )}
      </div>
      <div role="status" className="empty:hidden">
        {said !== "" && (
          <State sign="check" tone="good">
            {said}
          </State>
        )}
      </div>
      {save.state.at === "refused" && (
        <Button sign="again" onClick={() => void readAgain(["/soul"])}>
          {words.persona.readAgain}
        </Button>
      )}
    </div>
  );
}

/** Lines that go or come. A sign that nobody would see is written with its number. */
function Lines({ name, lines, mark }: { name: string; lines: readonly string[]; mark: string }) {
  return (
    <div>
      <p className="font-medium">{name}</p>
      <pre className="whitespace-pre-wrap break-words text-sm">
        {lines.map((line) => `${mark} ${exposedInText(line)}`).join("\n")}
      </pre>
    </div>
  );
}
