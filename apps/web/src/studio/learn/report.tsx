/**
 * What the engine has found out about a change of the program itself (plan §10.8 step 10): its report, letter by letter, and whether that still fits the
 * program and the word of the gate. A program and models have written it, so it is text and nothing else.
 */
import type { ChangeBundle } from "@harness/bff/wire";
import { ApiFailed } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Part } from "../../ui/page.tsx";
import { Box, Notice, State } from "../../ui/parts.tsx";
import { exposed, exposedInText } from "../../ui/text.ts";
import { useLearnWords } from "./words.ts";

/** The engine compares the whole program. */
const COMPARE_MS = 60_000;

export function Report({ id }: { id: string }) {
  const words = useLearnWords().report;
  // The engine of the terminal is started for each answer, so the page asks once and not again by itself.
  const found = useRead<ChangeBundle>(`/evolve/candidates/${encodeURIComponent(id)}/bundle`, {
    still: true,
    within: COMPARE_MS,
  });
  const why = found.error instanceof ApiFailed ? found.error : null;
  return (
    <Part title={words.title} about={words.about}>
      {why?.status === 404 ? (
        <p className="text-secondary">{words.none}</p>
      ) : why?.status === 503 ? (
        <Notice role="status" tone="warn" sign="ask" title={words.unknown}>
          <p lang="en">{exposed(why.message)}</p>
        </Notice>
      ) : (
        <Loaded found={found}>{(bundle) => <Bundle bundle={bundle} />}</Loaded>
      )}
    </Part>
  );
}

function Bundle({ bundle: { folder, report, state, why } }: { bundle: ChangeBundle }) {
  const words = useLearnWords().report;
  return (
    <div className="space-y-4">
      {state === "current" ? (
        <State sign="check" tone="good">
          {words.current}
        </State>
      ) : (
        <Notice role="status" tone="warn" sign="warn" title={words.outdated}>
          <ul className="list-disc space-y-1 ps-5">
            {why.map((one) => (
              <li key={one}>{exposed(words.reason(one))}</li>
            ))}
          </ul>
          <p>{words.again}</p>
        </Notice>
      )}
      <Box
        label={words.file}
        className="max-h-[32rem] rounded-md border border-subtle bg-surface p-3"
      >
        <pre lang="en" className="font-mono text-sm break-words whitespace-pre-wrap">
          {exposedInText(report)}
        </pre>
      </Box>
      <p className="text-sm text-secondary">
        {words.folder} <code className="break-all">{exposed(folder)}</code>
      </p>
    </div>
  );
}
