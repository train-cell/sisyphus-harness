/** What is wrong with the questions themselves, wherever they are shown. */
import { useSigned } from "../api/session.ts";
import { CommandLine, Notice } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";

/** Questions that nobody can answer: the record of them was changed, or cannot be read. */
export function Trouble({
  tampered,
  fault,
  hasHidden = false,
}: {
  tampered: readonly string[];
  fault: string | null;
  hasHidden?: boolean;
}) {
  const words = useWords();
  const { command } = useSigned();
  if (tampered.length === 0 && fault === null && !hasHidden) return null;
  return (
    <Notice
      role="alert"
      tone="bad"
      sign="warn"
      title={
        fault !== null
          ? `${words.question.fault} (${fault})`
          : hasHidden
            ? words.question.tamperedHere
            : words.question.tampered(tampered.length)
      }
    >
      <p>{words.question.tamperedNext}</p>
      <CommandLine>{`${command} doctor`}</CommandLine>
    </Notice>
  );
}
