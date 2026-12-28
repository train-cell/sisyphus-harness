/** The pictures of a message field in the Studio: a button that chooses one, each picture with its look and a way to take it out, and why one is not there. */
import { type GivenPicture, MOST_GIVEN_PICTURES } from "@harness/bff/wire";
import { useCallback, useRef, useState } from "react";
import { change, isSignedOut, newCommand } from "../api/client.ts";
import { useOver, useSigned } from "../api/session.ts";
import { Button, CommandLine } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";
import { Look } from "./look.tsx";
import { KINDS, PICTURE_MS, type Pictures, usePictures } from "./putting.ts";

/** `sessionId`: the conversation, because its own model counts. A new task has none yet. */
export function useStudioPictures(place: string, sessionId?: string): Pictures {
  const [over, setOver] = useState<unknown>(null);
  useOver(over);
  const ask = useCallback(
    async (picture: string) => {
      const talk = sessionId === undefined ? {} : { session_id: sessionId };
      const body = { command_id: newCommand(), picture, ...talk };
      try {
        return await change<GivenPicture>("POST", "/pictures", body, { within: PICTURE_MS });
      } catch (error) {
        if (isSignedOut(error)) setOver(error);
        throw error;
      }
    },
    [sessionId],
  );
  return usePictures(place, ask);
}

/** The words of the button are for a screen reader. */
const ONLY_SIGN = "[&>span]:sr-only";

/** `onTaken`: the button that was pressed is gone, so the field gets the focus. */
export function PicturesOf({
  pictures,
  onTaken,
}: {
  readonly pictures: Pictures;
  readonly onTaken: () => void;
}) {
  const { pictures: words } = useWords();
  const { command } = useSigned();
  const { all, isMaking, fault, take } = pictures;
  return (
    <>
      {all.length > 0 && (
        <ul aria-label={words.going} className="flex flex-wrap gap-2">
          {all.map(({ id, width, height, look }, at) => (
            <li
              key={id}
              className="flex items-center gap-2 rounded-md border border-strong bg-surface py-1 pl-1"
            >
              <Look
                look={look}
                name={words.one(at + 1, width, height)}
                className="h-10 max-w-24 rounded-sm bg-elevated object-contain"
              />
              <span aria-hidden="true" className="text-sm text-secondary">
                {width} × {height}
              </span>
              <Button
                isSmall
                look="quiet"
                sign="cross"
                className={ONLY_SIGN}
                onClick={() => {
                  take([id]);
                  onTaken();
                }}
              >
                {words.takeOut(at + 1)}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="text-sm text-secondary empty:hidden">
        {isMaking ? words.making : ""}
      </p>
      <div role="alert" className="space-y-1 text-warn empty:hidden">
        {fault !== null && <p>{words.faults[fault](MOST_GIVEN_PICTURES)}</p>}
        {fault === "unseen" && (
          <CommandLine>{`${command} models add PROVIDER MODEL --picture TOKENS`}</CommandLine>
        )}
      </div>
    </>
  );
}

/** `isShort`: only its sign stands there, and its name is what a screen reader says and what the mouse shows. */
export function ChoosePicture({
  pictures,
  isShort = false,
}: {
  readonly pictures: Pictures;
  readonly isShort?: boolean;
}) {
  const { pictures: words } = useWords();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button
        sign="picture"
        {...(isShort && { title: words.add, className: ONLY_SIGN })}
        onClick={() => input.current?.click()}
      >
        {words.add}
      </Button>
      {/* The button before it does its work, for the mouse, the keyboard and a screen reader. */}
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept={KINDS.join()}
        onChange={(event) => {
          pictures.add([...(event.target.files ?? [])]);
          // The same file can be chosen again.
          event.target.value = "";
        }}
      />
    </>
  );
}
