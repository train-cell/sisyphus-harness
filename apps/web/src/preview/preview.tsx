/**
 * Content of others, drawn in a frame that has no way to this page (plan H13 "Trust in previews"). The frame gets an address of its own from
 * the server, and the answer behind that address locks it in. This page puts the same lock on the frame, and hears nothing from it.
 */
import {
  type NewPreview,
  type PictureWish,
  PREVIEW_LETTERS,
  type PreviewWish,
} from "@harness/bff/wire";
import { useEffect, useState } from "react";
import { change, isSignedOut } from "../api/client.ts";
import { useOver } from "../api/session.ts";
import { useLayout } from "../ui/layout.ts";
import { Notice, Wrong } from "../ui/parts.tsx";
import { usePreviewWords } from "./words.ts";

/** Counted as the server counts them: a sign outside of the first plane is one letter. */
export const isTooLong = (text: string): boolean =>
  text.length > PREVIEW_LETTERS && [...text].length > PREVIEW_LETTERS;

/** The wish without the look of the page. A picture stays at the server: this page only says which one. */
type Shown = Pick<PreviewWish, "kind" | "text"> | Pick<PictureWish, "kind" | "path" | "run">;

export function Preview({ name, ...of }: { name: string } & Shown) {
  const words = usePreviewWords();
  const wish = JSON.stringify(of);
  const theme = useLayout((layout) => layout.theme);
  const language = useLayout((layout) => layout.language);
  const [address, setAddress] = useState<string | null>(null);
  /** The address whose text is drawn. One that takes too long, or never ends, is never here. */
  const [drawn, setDrawn] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  useOver(error);

  // An address works once. So another text, another look or another try asks for another one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another round asks again for the same
  useEffect(() => {
    const leave = new AbortController();
    setError(null);
    change<NewPreview>(
      "POST",
      "/files/preview",
      { ...JSON.parse(wish), theme, language },
      leave,
    ).then(
      ({ path }) => {
        if (!leave.signal.aborted) setAddress(path);
      },
      (why: unknown) => {
        if (!leave.signal.aborted) setError(why);
      },
    );
    return () => leave.abort();
  }, [wish, theme, language, round]);

  if (error !== null)
    return isSignedOut(error) ? null : (
      <Wrong error={error} onAgain={() => setRound((before) => before + 1)} />
    );
  return (
    <div className="space-y-2">
      <p role="status" className="text-sm text-muted">
        {address !== null && drawn === address ? words.about : words.loading}
      </p>
      {address !== null && (
        <iframe
          key={address}
          src={address}
          onLoad={() => setDrawn(address)}
          title={words.frame(name)}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="h-[60vh] min-h-64 w-full resize-y rounded-md border border-strong bg-surface"
        />
      )}
    </div>
  );
}

/** For a text that no preview takes. */
export function TooLong() {
  const words = usePreviewWords();
  return <Notice tone="quiet" sign="skip" title={words.tooLong} />;
}
