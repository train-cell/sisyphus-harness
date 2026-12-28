/**
 * /learn/gaps: what was missing when the harness tried to work, and how often, in the last 30 days (plan §10.2; M7.4 R8). The text of a
 * gap is the engine's, and stands as text. Below the list a person asks for a tool that closes one (`grow.tsx`).
 */
import type { Growing } from "@harness/bff/wire";
import { useRef, useState } from "react";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Button } from "../../ui/parts.tsx";
import { Table } from "../../ui/table.tsx";
import { exposed } from "../../ui/text.ts";
import { Grow } from "./grow.tsx";
import { LearnPage } from "./head.tsx";
import { useLearnWords } from "./words.ts";

/** One kind of gap, with how often the kernel counted it (`GET /api/v1/evolve/gaps`). */
interface GapCount {
  readonly gap_signature: string;
  readonly count: number;
}

interface Found {
  readonly items: GapCount[];
  readonly growing: Growing | null;
}

/** While a tool is made, the page looks this often for the next step. */
const LOOK_AGAIN_MS = 2_000;
/** Only a tool that is not there can be made. Its name comes from a model, and only a name of this form is one. */
const missingTool = (signature: string): string | null =>
  /^tool:([a-z][a-z0-9_]{1,63})$/.exec(signature)?.[1]?.replaceAll("_", " ") ?? null;
const DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What was missing, in words. The observer writes `tool:NAME` for a tool that is not there, and `TOOL:CODE` for a step that its tool could not
 * do (`diagnose.py`), so the code says what was missing and not the tool. For anything else the page has only its short name.
 */
function kindOf(
  signature: string,
  words: { readonly kinds: Readonly<Record<string, string>>; readonly noKindWords: string },
): string {
  const [tool = "", code = ""] = signature.split(":");
  const kind = tool === "tool" ? tool : code;
  return Object.hasOwn(words.kinds, kind)
    ? (words.kinds[kind] ?? words.noKindWords)
    : words.noKindWords;
}

export default function Gaps(_: PageProps) {
  const words = useLearnWords();
  // Read once: a new time on every render would ask again on every render.
  const [since] = useState(() => new Date(Date.now() - DAYS * DAY_MS).toISOString());
  const [wish, setWish] = useState("");
  const [isMade, setMade] = useState(false);
  const found = useRead<Found>(`/evolve/gaps?since=${encodeURIComponent(since)}`, {
    ...(isMade ? { every: LOOK_AGAIN_MS } : {}),
  });
  const growing = found.data?.growing ?? null;
  if ((growing?.state === "works") !== isMade) setMade(!isMade);
  const below = useRef<HTMLDivElement>(null);
  /** The field may be far below the list, so whoever presses is led to it. */
  const take = (tool: string) => {
    setWish(tool);
    below.current?.querySelector("input")?.focus();
  };
  return (
    <LearnPage path="/learn/gaps" about={words.gaps.about}>
      <Loaded found={found}>
        {(data) =>
          data.items.length === 0 ? (
            <Empty sign="skip" title={words.gaps.none}>
              <p>{words.gaps.noneAbout}</p>
            </Empty>
          ) : (
            <Table
              caption={words.gaps.column.what}
              rows={data.items}
              keyOf={(gap) => gap.gap_signature}
              columns={[
                {
                  name: words.gaps.column.what,
                  isName: true,
                  show: (gap) => (
                    <>
                      <span className="block">{kindOf(gap.gap_signature, words.gaps)}</span>
                      <code className="block text-xs text-secondary">
                        {exposed(gap.gap_signature)}
                      </code>
                    </>
                  ),
                },
                {
                  name: words.gaps.column.times,
                  isNumber: true,
                  show: (gap) => words.gaps.times(gap.count),
                },
                {
                  name: words.gaps.column.close,
                  show: (gap) => {
                    const tool = missingTool(gap.gap_signature);
                    return tool === null || isMade ? null : (
                      <Button isSmall onClick={() => take(tool)}>
                        {words.gaps.grow.take}
                      </Button>
                    );
                  },
                },
              ]}
            />
          )
        }
      </Loaded>
      <div ref={below}>
        <Grow growing={growing} wish={wish} onWish={setWish} />
      </div>
    </LearnPage>
  );
}
