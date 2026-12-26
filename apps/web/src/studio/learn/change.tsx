/** Before and after of one change (plan §11.4 "Evolution lab"). Without a change in the address it is the list to choose one from. */
import { idOf } from "@harness/cli/history/about";
import type { PageProps } from "../../app/page-entry.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Part } from "../../ui/page.tsx";
import { ChangeLine, OlderChanges, useChanges } from "./change-line.tsx";
import { LearnPage } from "./head.tsx";
import { NotBuilt } from "./not-built.tsx";
import { useLearnWords } from "./words.ts";

export default function OneChange({ rest: [id] }: PageProps) {
  return id === undefined ? (
    <Choice />
  ) : (
    <NotBuilt path="/learn/change" inTerminal={`evolve show ${id}`} />
  );
}

function Choice() {
  const words = useLearnWords();
  const found = useChanges();
  return (
    <LearnPage path="/learn/change" about={words.change.about}>
      <Loaded found={found}>
        {(changes) =>
          changes.length === 0 ? (
            <Empty title={words.change.none}>
              <p>{words.change.noneAbout}</p>
            </Empty>
          ) : (
            <Part title={words.change.choose} about={words.change.chooseAbout}>
              <ul>
                {changes.map((one) => (
                  <ChangeLine key={idOf(one)} one={one} />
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
