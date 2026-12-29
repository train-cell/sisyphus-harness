/**
 * What the folder of this project starts by itself, and the yes or the no of the person to it (plan §6.1): the list of `folders allow`, whole, before
 * the buttons. It stands where somebody needs it: before a task, at a check that did not run, and in the settings. A phone never gets it.
 */
import type { SiteFolderAsk } from "@harness/bff/wire";
import { useId, useState } from "react";
import { useChange } from "../api/change.ts";
import { useRead } from "../api/read.ts";
import { Outcome } from "../ui/consequence.tsx";
import { useLayout } from "../ui/layout.ts";
import { Button, Fact, Facts } from "../ui/parts.tsx";
import { exposed, exposedName } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { Answers, useQuiet } from "./answers.tsx";

interface Found {
  readonly asks: SiteFolderAsk | null;
}

/** `isAlways`: also when nothing waits for an answer, for whoever wants to read it or to say something else. */
export function FolderAsk({ isAlways = false }: { readonly isAlways?: boolean }) {
  const { data } = useRead<Found>("/folder");
  // Whoever has just answered here still sees what they have said.
  const [isAnswered, setAnswered] = useState(false);
  const asks = data?.asks ?? null;
  if (asks === null || !(asks.waits || isAlways || isAnswered)) return null;
  return <Ask key={asks.sha256} asks={asks} onSaid={() => setAnswered(true)} />;
}

interface AskProps {
  readonly asks: SiteFolderAsk;
  readonly onSaid: () => void;
}

function Ask({ asks, onSaid }: AskProps) {
  const { folder: words } = useWords();
  const language = useLayout(({ language }) => language);
  const title = useId();
  const quiet = useQuiet(asks.sha256);
  const { state, send } = useChange<{ sha256: string; answer: "yes" | "no" }, Found>({
    ...{ method: "POST", path: "/folder", touches: ["/folder", "/permissions"] },
    onDone: onSaid,
  });
  const isBusy = state.at === "sending";
  const say = (answer: "yes" | "no") => void send({ sha256: asks.sha256, answer });
  return (
    <section
      aria-labelledby={title}
      className="space-y-4 rounded-md border border-strong bg-surface p-4"
    >
      <h3 id={title} className="font-semibold">
        {asks.title[language]}
      </h3>
      <Facts>
        {asks.rows[language].map(([name, text], at) => (
          // Two files of a project can name a server alike, and a list never changes its order here.
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows are those of one digest
          <Fact key={at} name={exposedName(name)}>
            <span className="wrap-anywhere whitespace-pre-wrap">{exposed(text)}</span>
          </Fact>
        ))}
      </Facts>
      {asks.answer !== null && <p>{words.said[asks.answer]}</p>}
      <Answers
        id={asks.sha256}
        labelledBy={title}
        quiet={quiet}
        isBusy={isBusy || asks.answer === "yes"}
        yes={words.yes}
        onYes={() => say("yes")}
      >
        <Button sign="cross" isBusy={isBusy || asks.answer === "no"} onClick={() => say("no")}>
          {words.no}
        </Button>
      </Answers>
      {state.at !== "done" && <Outcome state={state} />}
    </section>
  );
}
