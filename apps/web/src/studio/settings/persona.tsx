/**
 * The persona (`SOUL.md` in the home, plan §14 and the order of M7.5 step 4): the text about tone and address that a conversation reads once
 * when it starts. The page shows the count in tokens, what changes before a save, and keeps the version before so that the person can go
 * back to it. A change counts from the next conversation; no run reads it yet, and the page says so.
 */

import type { SiteSoul } from "@harness/bff/wire";
import { useEffect, useState } from "react";
import { useChange } from "../../api/change.ts";
import { change } from "../../api/client.ts";
import { useRead, useReadAgain } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { TextArea } from "../../ui/fields.tsx";
import { useLayout } from "../../ui/layout.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button } from "../../ui/parts.tsx";
import { useWords } from "../../words/index.ts";
import { useSettingsWords } from "./words.ts";

type Answer = {
  readonly kind: "counted" | "estimated";
  readonly tokens: number;
  readonly limit: number;
};
type Count = Answer | { readonly kind: "failed" };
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
  const found = useRead<SiteSoul>("/soul");
  return (
    <Page title={words.persona.title} about={words.persona.about}>
      <Loaded found={found}>{(view) => <Editor view={view} />}</Loaded>
    </Page>
  );
}

function Editor({ view }: { view: SiteSoul }) {
  const words = useSettingsWords();
  const shared = useWords();
  const language = useLayout(({ language }) => language);
  // The numbers are written as the language writes them: 1,000 in English, 1.000 in Greek.
  const numberOf = (value: number): string => new Intl.NumberFormat(language).format(value);
  const readAgain = useReadAgain();
  const [draft, setDraft] = useState(view.text);
  const [isSaved, setSaved] = useState(false);
  const [count, setCount] = useState<Count | null>(null);

  // The count is asked a moment after the last letter, and only for the text that is on the page now.
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      change<Answer>("POST", "/soul/count", { text: draft })
        .then((answer) => {
          if (alive) setCount(answer);
        })
        .catch(() => {
          if (alive) setCount({ kind: "failed" });
        });
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [draft]);

  const save = useChange<Write, unknown>({
    method: "PUT",
    path: "/soul",
    touches: ["/soul"],
    onDone: () => setSaved(true),
  });
  const back = useChange<Write, unknown>({
    method: "PUT",
    path: "/soul",
    touches: ["/soul"],
    onDone: () => setDraft(view.previous ?? ""),
  });

  const overBy =
    count !== null && count.kind !== "failed" && count.tokens > count.limit ? count.tokens : null;
  const diff = changedLines(view.text, draft);
  const isSame = diff.removed.length === 0 && diff.added.length === 0;
  const body: Write = { text: draft, expected_revision: view.revision };

  return (
    <div className="space-y-6">
      {view.text === "" && <p className="text-secondary">{words.persona.none}</p>}
      <Part title={words.persona.editTitle}>
        <div className="space-y-2">
          <TextArea
            label={words.persona.text}
            hint={words.persona.textHint}
            value={draft}
            rows={10}
            onChange={(next) => {
              setSaved(false);
              setDraft(next);
            }}
          />
          <p className="text-sm text-secondary" aria-live="polite">
            {count === null
              ? ""
              : count.kind === "failed"
                ? words.persona.countNone
                : words.persona.count(numberOf(count.tokens), numberOf(count.limit))}
          </p>
          {count?.kind === "estimated" && (
            <p className="text-sm text-muted">{words.persona.countEstimate}</p>
          )}
          {overBy !== null && (
            <p className="font-medium text-fail">{words.persona.over(numberOf(overBy))}</p>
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
              <div>
                <p className="font-medium">{words.persona.removed}</p>
                <pre className="whitespace-pre-wrap break-words text-sm">
                  {diff.removed.join("\n")}
                </pre>
              </div>
            )}
            {diff.added.length > 0 && (
              <div>
                <p className="font-medium">{words.persona.added}</p>
                <pre className="whitespace-pre-wrap break-words text-sm">
                  {diff.added.join("\n")}
                </pre>
              </div>
            )}
          </div>
        )}
      </Part>
      <div className="flex flex-wrap items-start gap-3">
        {overBy !== null || isSame ? null : (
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
      {isSaved && <p className="text-pass">{words.persona.saved}</p>}
      {save.state.at === "refused" && (
        <Button sign="again" onClick={() => void readAgain(["/soul"])}>
          {shared.again}
        </Button>
      )}
    </div>
  );
}
