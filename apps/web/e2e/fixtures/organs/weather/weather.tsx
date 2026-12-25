/** The page of a small interface plugin: it uses the controls, the words and the reads of the Studio, and brings none of its own. */
import type { RunList } from "@harness/bff/wire";
import { useRead } from "../../../../src/api/read.ts";
import type { PageProps } from "../../../../src/app/page-entry.ts";
import { Loaded } from "../../../../src/ui/loaded.tsx";
import { Page } from "../../../../src/ui/page.tsx";
import { wordsOf } from "../../../../src/words/index.ts";

const useWeatherWords = wordsOf(
  { title: "Weather", runs: (n: number) => `Sunny over ${n} runs`, at: "Place" },
  { title: "Καιρός", runs: (n) => `Ήλιος πάνω από ${n} εκτελέσεις`, at: "Τόπος" },
);

export default function Weather({ rest: [place] }: PageProps) {
  const words = useWeatherWords();
  const found = useRead<RunList>("/runs?limit=5");
  return (
    <Page title={words.title}>
      <Loaded found={found}>{({ runs }) => <p>{words.runs(runs.length)}</p>}</Loaded>
      {place !== undefined && (
        <p>
          {words.at}: {place}
        </p>
      )}
    </Page>
  );
}
