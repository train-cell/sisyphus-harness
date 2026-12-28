/** An address of "Learn" whose page is not built yet. It says so, and names the line for the terminal that shows the same until then. */
import { useSigned } from "../../api/session.ts";
import { Empty } from "../../ui/loaded.tsx";
import { CommandLine } from "../../ui/parts.tsx";
import { LearnPage, type LearnPath } from "./head.tsx";
import { useLearnWords } from "./words.ts";

export function NotBuilt({
  path,
  inTerminal,
}: {
  path: LearnPath;
  /** What to type after the name of the program. Without it nothing shows the same today. */
  inTerminal?: string;
}) {
  const words = useLearnWords();
  const { command } = useSigned();
  return (
    <LearnPage path={path}>
      <Empty sign="skip" title={words.notBuilt.title}>
        {inTerminal === undefined ? (
          <p>{words.notBuilt.nowhere}</p>
        ) : (
          <>
            <p>{words.notBuilt.inTerminal}</p>
            <CommandLine>{`${command} ${inTerminal}`}</CommandLine>
          </>
        )}
      </Empty>
    </LearnPage>
  );
}
