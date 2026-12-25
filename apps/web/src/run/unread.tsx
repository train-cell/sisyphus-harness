/**
 * What a person said to a run that had ended before it read it. The words arrive in the moment of the end, or the run fails or is stopped
 * while they wait. Nobody reads them any more, so the person decides: a new run begins with them, or they go.
 */
import type { Begun, Run, UnreadWords } from "@harness/bff/wire";
import { useId, useRef } from "react";
import { useChange } from "../api/change.ts";
import { LONG_MS } from "../api/client.ts";
import { useRead } from "../api/read.ts";
import { Outcome } from "../ui/consequence.tsx";
import { Button, State } from "../ui/parts.tsx";
import { Prose } from "../ui/safe-text.tsx";
import { useWords } from "../words/index.ts";

export function Unread({ run, onBegun }: { run: Run; onBegun: (runId: string) => void }) {
  const { say: words } = useWords();
  const id = useId();
  const at = `/runs/${encodeURIComponent(run.run_id)}/unread`;
  const { data } = useRead<{ readonly items: readonly UnreadWords[] }>(
    run.receipt === undefined ? null : at,
  );
  const begun = useRef("");
  const next = useChange<{ text: string }, Begun>({
    ...{ method: "POST", path: `/sessions/${encodeURIComponent(run.session_id)}/messages` },
    ...{ touches: ["/runs"], within: LONG_MS },
    onDone: ({ run_id }) => {
      begun.current = run_id;
    },
  });
  const forget = useChange<{ message_id: string }>({
    ...{ method: "POST", path: `${at}/forget`, touches: [at] },
  });
  const items = data?.items ?? [];
  if (run.receipt === undefined || items.length === 0) return null;
  const isBusy = next.state.at === "sending" || forget.state.at === "sending";

  const forgetAll = async () => {
    for (const { message_id } of items) if (!(await forget.send({ message_id }))) return;
  };
  // The new run comes first: when the page is closed between the two, the words are still here, and nothing is lost.
  const begin = async () => {
    if (!(await next.send({ text: items.map(({ text }) => text).join("\n\n") }))) return;
    await forgetAll();
    onBegun(begun.current);
  };

  return (
    <section
      aria-labelledby={id}
      className="space-y-3 rounded-md border border-warn bg-surface p-4"
    >
      <h2 id={id} className="font-medium">
        <State sign="warn" tone="warn">
          {words.unread}
        </State>
      </h2>
      {items.map(({ message_id, text }) => (
        <Prose key={message_id} text={text} most={12} />
      ))}
      <div className="flex flex-wrap gap-2">
        <Button look="main" isBusy={isBusy} onClick={() => void begin()}>
          {words.beginWith}
        </Button>
        <Button isBusy={isBusy} onClick={() => void forgetAll()}>
          {words.forget}
        </Button>
      </div>
      <Outcome state={next.state} />
      <Outcome state={forget.state} />
    </section>
  );
}
