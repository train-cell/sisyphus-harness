/**
 * The third answer to a question about a command: a yes to all commands like it (plan §6.2). It is a rule of the person, and they read it whole
 * before they can say yes to it. The server has let the kernel judge it, and nothing is written before the yes.
 */
import type { AlwaysRule } from "@harness/bff/wire";
import { useId } from "react";
import { useRead } from "../api/read.ts";
import { useLayout } from "../ui/layout.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Button, Fact, Facts } from "../ui/parts.tsx";
import { exposed, exposedName } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { Answers, useQuiet } from "./answers.tsx";

interface AlwaysProps {
  /** Of the question. */
  readonly id: string;
  readonly isBusy: boolean;
  readonly onYes: (sha256: string) => void;
  readonly onBack: () => void;
}

export function Always({ id, isBusy, onYes, onBack }: AlwaysProps) {
  const { question: words } = useWords();
  // Each look at it starts a kernel that judges the rule, so it is read once.
  const found = useRead<AlwaysRule>(`/approvals/${encodeURIComponent(id)}/always`, { still: true });
  return (
    <section className="space-y-4 border-t border-strong pt-4">
      <Loaded found={found}>
        {(rule) => <Rule id={id} rule={rule} isBusy={isBusy} onYes={onYes} onBack={onBack} />}
      </Loaded>
      {found.data === undefined && (
        <Button sign="cross" onClick={onBack}>
          {words.notAlways}
        </Button>
      )}
    </section>
  );
}

function Rule({ id, rule, isBusy, onYes, onBack }: AlwaysProps & { rule: AlwaysRule }) {
  const { question: words } = useWords();
  const language = useLayout(({ language }) => language);
  const title = useId();
  const quiet = useQuiet(rule.sha256);
  return (
    <>
      <h4 id={title} className="font-semibold">
        {rule.title[language]}
      </h4>
      <Facts>
        {rule.rows[language].map(([name, text]) => (
          <Fact key={name} name={exposedName(name)}>
            <span className="wrap-anywhere whitespace-pre-wrap">{exposed(text)}</span>
          </Fact>
        ))}
      </Facts>
      <Answers
        id={id}
        labelledBy={title}
        quiet={quiet}
        isBusy={isBusy}
        yes={words.allowAlways}
        onYes={() => onYes(rule.sha256)}
      >
        <Button sign="cross" isBusy={isBusy} onClick={onBack}>
          {words.notAlways}
        </Button>
      </Answers>
    </>
  );
}
