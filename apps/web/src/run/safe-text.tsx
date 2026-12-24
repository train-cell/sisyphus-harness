/** Text of others on the screen. React puts it there as text, never as a part of the page. */
import { memo, useMemo, useState } from "react";
import { Icon } from "./icons.tsx";
import { Button } from "./parts.tsx";
import { firstLines, partsOf, plain } from "./text.ts";
import { useWords } from "./words/index.ts";

export const SafeText = memo(function SafeText({ text }: { text: string }) {
  const words = useWords();
  const parts = useMemo(() => partsOf(plain(text)), [text]);
  return parts.map((part, at) =>
    typeof part === "string" ? (
      part
    ) : (
      <a
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a text have no name but their place
        key={at}
        href={part.href}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        className="text-amber underline underline-offset-2 hover:text-amber-hover"
      >
        {part.text}
        {part.host !== null && ` (${words.goesTo(part.host)})`}
        <Icon sign="outside" className="ms-0.5 inline align-[-0.1em]" />
        <span className="sr-only"> ({words.opensOutside})</span>
      </a>
    ),
  );
});

/** Words of a person or a model. A very long one is folded, so that it does not hide what comes after it. */
export function Prose({ text, most = 60 }: { text: string; most?: number }) {
  const words = useWords();
  const [isWhole, setWhole] = useState(false);
  const { shown, left } = useMemo(() => firstLines(plain(text), most), [text, most]);
  return (
    <div className="space-y-2">
      <p className="max-w-[75ch] whitespace-pre-wrap">
        <SafeText text={isWhole ? text : shown} />
      </p>
      {left > 0 && (
        <Button isSmall look="quiet" aria-expanded={isWhole} onClick={() => setWhole(!isWhole)}>
          {isWhole
            ? words.activity.showLess
            : `${words.activity.showMore} (${words.call.moreLines(left)})`}
        </Button>
      )}
    </div>
  );
}
