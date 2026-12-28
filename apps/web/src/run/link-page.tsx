/**
 * A link to a conversation: `/s/ID`, and what a link of the desktop app opens. It leads to the newest run of the conversation, where all of it
 * stands. It only reads: whoever follows a link of somebody else has begun, answered and written nothing.
 */
import type { RunList } from "@harness/bff/wire";
import { useEffect } from "react";
import { useRead } from "../api/read.ts";
import { useFrameWords } from "../app/words.ts";
import { isRunId as isId, linkTo, rename, runPath } from "../ui/address.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";

/** `rest`: what stands in the address after `/s`. */
export function LinkPage({ rest }: { rest: readonly string[] }) {
  const { link } = useFrameWords();
  const [id = "", ...more] = rest;
  const isWhole = more.length === 0 && isId(id);
  const found = useRead<RunList>(
    isWhole ? `/runs?session_id=${encodeURIComponent(id)}&limit=1` : null,
  );
  const newest = found.data?.runs[0]?.run_id;
  useEffect(() => {
    // "Back" leads to the page before the link, and not into it again.
    if (newest !== undefined) rename(runPath(newest));
  }, [newest]);
  if (!isWhole) return <Nothing {...link.damaged} />;
  if (found.data !== undefined && newest === undefined) return <Nothing {...link.unknown} />;
  return (
    <Page title={link.opens}>
      <Loaded found={found}>{() => <p role="status">{link.opens}</p>}</Loaded>
    </Page>
  );
}

function Nothing({ title, about }: { title: string; about: string }) {
  const { link } = useFrameWords();
  return (
    <Page title={title} about={about}>
      <a
        {...linkTo("/history")}
        className="inline-flex min-h-11 items-center rounded-md bg-amber px-4 py-2 font-semibold text-on-amber hover:bg-amber-hover"
      >
        {link.all}
      </a>
    </Page>
  );
}
