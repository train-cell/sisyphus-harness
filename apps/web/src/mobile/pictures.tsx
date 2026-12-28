/** The pictures of the message on the phone: a button that chooses one, each picture with its look and a way to take it out, and why one is not there. */
import { MOST_GIVEN_PICTURES } from "@harness/bff/wire";
import { useRef } from "react";
import { Look } from "../run/look.tsx";
import { KINDS, type Pictures } from "../run/putting.ts";
import { useLive } from "./context.ts";
import { Icon, State } from "./icons.tsx";

/** `onTaken`: the button that was pressed is gone, so the field gets the focus. */
export function PicturesOf({
  pictures,
  onTaken,
}: {
  readonly pictures: Pictures;
  readonly onTaken: () => void;
}) {
  const { words } = useLive();
  const { all, isMaking, fault, take } = pictures;
  return (
    <>
      {all.length === 0 ? null : (
        <ul className="pictures" aria-label={words.pictureGoing}>
          {all.map(({ id, width, height, look }, at) => (
            <li key={id}>
              <Look look={look} name={words.pictureOne(at + 1, width, height)} className="" />
              <span aria-hidden="true" className="help">
                {width} × {height}
              </span>
              <button
                type="button"
                aria-label={words.pictureOut(at + 1)}
                onClick={() => {
                  take([id]);
                  onTaken();
                }}
              >
                <Icon sign="fail" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div role="status" className="told">
        {isMaking ? <State sign="wait">{words.pictureMaking}</State> : null}
      </div>
      <div role="alert" className="told">
        {fault === null ? null : (
          <State sign="warn">{words.pictureFaults[fault](MOST_GIVEN_PICTURES)}</State>
        )}
      </div>
    </>
  );
}

export function ChoosePicture({ pictures }: { readonly pictures: Pictures }) {
  const { words } = useLive();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" onClick={() => input.current?.click()}>
        <Icon sign="picture" />
        {words.pictureAdd}
      </button>
      {/* The button before it does its work, for the finger, the keyboard and a screen reader. */}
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
