/**
 * /learn/refused: the changes that were refused, each with its reason in the words of the terminal (plan §10.6; M7.4 R7). The reason is
 * the kernel's sentence, or the terminal's Greek for it; a sentence that nobody has put into Greek stands as it was written.
 */
import type { CandidateView } from "@harness/bff/wire";
import { isDamaged } from "@harness/bff/wire";
import { idOf } from "@harness/cli/history/about";
import { reasonText } from "@harness/cli/history/reasons";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useLayout } from "../../ui/layout.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Part } from "../../ui/page.tsx";
import { exposed } from "../../ui/text.ts";
import { ChangeLine, OlderChanges, useChanges } from "./change-line.tsx";
import { useChangeWords } from "./change-words.ts";
import { LearnPage } from "./head.tsx";
import { useLearnWords } from "./words.ts";

export default function Refused(_: PageProps) {
  const words = useLearnWords();
  const found = useChanges("rejected");
  return (
    <LearnPage path="/learn/refused" about={words.refused.about}>
      <Loaded found={found}>
        {(list) =>
          list.length === 0 ? (
            <Empty sign="skip" title={words.refused.none}>
              <p>{words.refused.noneAbout}</p>
            </Empty>
          ) : (
            <Part title={words.refused.list}>
              <ul>
                {list.map((one) => (
                  <ChangeLine key={idOf(one)} one={one}>
                    {isDamaged(one) ? null : <Reason id={idOf(one)} />}
                  </ChangeLine>
                ))}
              </ul>
              <OlderChanges found={found} />
            </Part>
          )
        }
      </Loaded>
    </LearnPage>
  );
}

/** The reason of one refused change, from its story: the same words that the terminal gives under "Because". */
function Reason({ id }: { id: string }) {
  const words = useLearnWords();
  const changeWords = useChangeWords();
  const language = useLayout((layout) => layout.language);
  const { data, error } = useRead<CandidateView>(`/evolve/candidates/${encodeURIComponent(id)}`);
  if (data === undefined)
    return error === null ? (
      <p className="text-sm text-secondary" role="status">
        {words.refused.reading}
      </p>
    ) : (
      <p className="text-sm text-secondary">{words.refused.noReason}</p>
    );
  const { reason } = data.story;
  return (
    <p className="text-sm">
      {reason === null
        ? words.refused.noReason
        : exposed(`${changeWords.reason}: ${reasonText(reason, language)}`)}
    </p>
  );
}
