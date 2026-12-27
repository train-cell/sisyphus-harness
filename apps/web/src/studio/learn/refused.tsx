/**
 * /learn/refused: the changes that were refused, each with its reason in the words of the terminal (plan §10.6; M7.4 R7). The reason is
 * the kernel's sentence, or the terminal's Greek for it; a sentence that nobody has put into Greek stands as it was written.
 */
import { isDamaged } from "@harness/bff/wire";
import { idOf } from "@harness/cli/history/about";
import { reasonText } from "@harness/cli/history/reasons";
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
                    {isDamaged(one) ? null : <Reason reason={one.reason} />}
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

/** The reason of one refused change, as the list has it: the same words that the terminal gives under "Because". */
function Reason({ reason }: { reason: string | null }) {
  const words = useLearnWords().refused;
  const changeWords = useChangeWords();
  const language = useLayout((layout) => layout.language);
  return (
    <p className="text-sm">
      {reason === null
        ? words.noReason
        : exposed(`${changeWords.reason}: ${reasonText(reason, language)}`)}
    </p>
  );
}
