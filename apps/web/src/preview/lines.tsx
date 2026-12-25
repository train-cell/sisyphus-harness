/**
 * The number of a line as the way to a comment on it, and the comments below the line. A whole table has one stop for the Tab key: the
 * arrow keys go from line to line, so that nobody has to press Tab two thousand times to get past a file.
 */
import {
  createContext,
  type KeyboardEvent,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Icon } from "../ui/icons.tsx";
import { Button } from "../ui/parts.tsx";
import { type Comment, type Place, useAllComments, useComments } from "./comments.ts";
import { usePreviewWords } from "./words.ts";

/** What the comments are about, or null where nobody can comment. */
const Topic = createContext<string | null>(null);
export const CommentsOn = Topic.Provider;

const MARK = "button[data-line]";

/** Keys on a table of lines. Only one number at a time can be reached with Tab: the one where the person was last. */
export function onLineKeys(event: KeyboardEvent<HTMLElement>): void {
  const here = (event.target as HTMLElement).closest<HTMLElement>(MARK);
  if (here === null || event.altKey || event.ctrlKey || event.metaKey) return;
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(MARK)];
  const at = all.indexOf(here);
  const next = {
    ArrowDown: at + 1,
    ArrowUp: at - 1,
    PageDown: Math.min(at + 20, all.length - 1),
    PageUp: Math.max(at - 20, 0),
    Home: 0,
    End: all.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  all[next]?.focus();
}

/** The number that has the focus is the one that Tab comes back to. */
function onMarkFocus(mark: HTMLElement): void {
  const table = mark.closest("table");
  for (const one of table?.querySelectorAll<HTMLElement>(`${MARK}[tabindex="0"]`) ?? [])
    one.tabIndex = -1;
  mark.tabIndex = 0;
}

interface MarkProps {
  readonly line: number | null;
  readonly isBefore?: boolean;
  readonly isFirst: boolean;
  readonly isOpen: boolean;
  readonly onOpen: () => void;
}

export function LineNumber({ line, isBefore = false, isFirst, isOpen, onOpen }: MarkProps) {
  const words = usePreviewWords();
  const topic = useContext(Topic);
  if (line === null || topic === null) return line;
  return (
    <button
      type="button"
      data-line={line}
      tabIndex={isFirst ? 0 : -1}
      aria-label={words.line(line, isBefore)}
      title={words.line(line, isBefore)}
      aria-expanded={isOpen}
      onFocus={(event) => onMarkFocus(event.currentTarget)}
      onClick={onOpen}
      className="block min-h-6 w-full min-w-6 px-1 text-end tabular-nums hover:bg-amber-soft hover:text-primary hover:underline"
    >
      {line}
    </button>
  );
}

/** Below a line: what the person has said about it, and the field for something new. */
export function LineComments({
  place,
  columns,
  isOpen,
  onClose,
}: {
  place: Place;
  columns: number;
  isOpen: boolean;
  onClose: () => void;
}) {
  const topic = useContext(Topic);
  const all = useComments(topic ?? "");
  if (topic === null) return null;
  const mine = all.filter(
    ({ path, line, isBefore }) =>
      path === place.path && line === place.line && isBefore === place.isBefore,
  );
  if (mine.length === 0 && !isOpen) return null;
  return (
    <tr className="bg-surface">
      <td colSpan={columns} className="border-y border-amber p-3 font-sans whitespace-normal">
        <div className="sticky start-3 max-w-prose space-y-3">
          {mine.map((comment) => (
            <Written key={comment.id} topic={topic} comment={comment} />
          ))}
          {isOpen && <Writing topic={topic} place={place} onClose={onClose} />}
        </div>
      </td>
    </tr>
  );
}

export function Written({ topic, comment }: { topic: string; comment: Comment }) {
  const words = usePreviewWords();
  const drop = useAllComments((all) => all.drop);
  return (
    <div className="flex items-start gap-3">
      <Icon sign="text" className="mt-1 text-amber" />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-muted">{words.mine}</p>
        <p className="whitespace-pre-wrap">{comment.text}</p>
      </div>
      <Button
        isSmall
        look="quiet"
        aria-label={`${words.drop}: ${words.at(comment.called ?? comment.path, comment.line, comment.isBefore)}`}
        onClick={() => drop(topic, new Set([comment.id]))}
      >
        {words.drop}
      </Button>
    </div>
  );
}

function Writing({ topic, place, onClose }: { topic: string; place: Place; onClose: () => void }) {
  const words = usePreviewWords();
  const add = useAllComments((all) => all.add);
  const [text, setText] = useState("");
  const [isEmpty, setEmpty] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const id = useId();
  const keep = () => {
    if (text.trim() === "") {
      setEmpty(true);
      field.current?.focus();
      return;
    }
    add(topic, place, text);
    onClose();
  };
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block font-medium">
        {words.comment}
      </label>
      <textarea
        ref={field}
        id={id}
        rows={3}
        maxLength={4_000}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setEmpty(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && text.trim() === "") onClose();
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) keep();
        }}
        aria-invalid={isEmpty}
        aria-describedby={`${id}-problem`}
        className="block w-full rounded-md border border-control bg-canvas p-3"
      />
      <p id={`${id}-problem`} role="alert" className="text-fail empty:hidden">
        {isEmpty ? words.empty : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button isSmall look="main" onClick={keep}>
          {words.keep}
        </Button>
        <Button isSmall onClick={onClose}>
          {words.leave}
        </Button>
      </div>
    </div>
  );
}

/** Which line of a table has its field open. The number gets the focus back when the field closes. */
export function useOpenLine(): {
  readonly isOpen: (line: number | null, isBefore: boolean) => boolean;
  readonly toggle: (line: number | null, isBefore: boolean) => void;
  readonly close: () => void;
} {
  const [open, setOpen] = useState<string | null>(null);
  const from = useRef<HTMLElement | null>(null);
  const keyOf = (line: number | null, isBefore: boolean) =>
    `${isBefore ? "before" : "now"} ${line}`;
  return {
    isOpen: (line, isBefore) => line !== null && open === keyOf(line, isBefore),
    toggle: (line, isBefore) => {
      const key = keyOf(line, isBefore);
      if (open !== key && document.activeElement instanceof HTMLElement)
        from.current = document.activeElement;
      setOpen(open === key ? null : key);
    },
    close: () => {
      setOpen(null);
      from.current?.focus();
    },
  };
}
