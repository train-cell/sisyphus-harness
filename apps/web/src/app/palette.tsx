/**
 * The one place to find a page, a run or a command (plan H13 "Desktop layout"). The commands are those of the terminal, out of its own
 * list. One that has a page opens it. Any other one is copied, because the page never does something that it cannot show.
 */
import type { Capabilities, CommandLine, RunList } from "@harness/bff/wire";
import { type KeyboardEvent, useId, useMemo, useState } from "react";
import { useAsking } from "../api/approvals.ts";
import { useRead } from "../api/read.ts";
import { useSigned } from "../api/session.ts";
import { stateOf } from "../run/states.ts";
import { go, isRunId, runPath } from "../ui/address.ts";
import { Dialog } from "../ui/dialog.tsx";
import { Icon, type Sign } from "../ui/icons.tsx";
import { useLayout } from "../ui/layout.ts";
import { oneLine } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { useComputer } from "./computer.tsx";
import { useStudioPages } from "./organs.ts";
import { useFrameWords } from "./words.ts";

const MOST_SHOWN = 40;

interface Entry {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly kind: string;
  readonly sign: Sign;
  /** What is typed is looked for here, without marks and capitals. */
  readonly found: string;
  /** True when the window has to stay, because it still has something to say. */
  readonly act: () => boolean | Promise<boolean>;
}

/** Letters without marks, so `μαθηση` finds `Μάθηση` and `cafe` finds `café`. */
export const bare = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    // The last letter of a Greek word has a form of its own.
    .replaceAll("ς", "σ");

export function Palette({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const words = useFrameWords();
  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={words.palette.title}>
      <Finder onClose={onClose} />
    </Dialog>
  );
}

function Finder({ onClose }: { onClose: () => void }) {
  const { palette: words } = useFrameWords();
  const id = useId();
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState(0);
  const [note, setNote] = useState("");
  const all = useEntries(setNote);
  // Never a list of a moment ago: whoever types and presses Enter at once would open what stood first before.
  const shown = useMemo(() => {
    const parts = bare(typed)
      .split(/\s+/)
      .filter((part) => part !== "");
    const found = all.filter((entry) => parts.every((part) => entry.found.includes(part)));
    const run = typed.trim();
    // An ID can be typed whole. One that is in the list stands there already.
    if (/\d/.test(run) && isRunId(run) && found.length === 0)
      return [
        {
          id: `run ${run}`,
          name: words.openRun(run),
          about: "",
          kind: words.run,
          sign: "open" as const,
          found: run,
          act: () => {
            go(runPath(run));
            return false;
          },
        },
      ];
    return found.slice(0, MOST_SHOWN);
  }, [all, typed, words]);
  const chosen = Math.min(at, Math.max(0, shown.length - 1));

  const does = async (entry: Entry | undefined) => {
    if (entry !== undefined && !(await entry.act())) onClose();
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const steps: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };
    const step = steps[event.key];
    if (step !== undefined && shown.length > 0) {
      event.preventDefault();
      const next = (chosen + step + shown.length) % shown.length;
      setAt(next);
      document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      void does(shown[chosen]);
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label htmlFor={id} className="block font-medium">
          {words.field}
        </label>
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={shown.length > 0 ? `${id}-${chosen}` : undefined}
          aria-describedby={`${id}-hint`}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setAt(0);
            setNote("");
          }}
          onKeyDown={onKey}
          // biome-ignore lint/a11y/noAutofocus: the person has opened this window to type here
          autoFocus
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          className="min-h-11 w-full rounded-md border border-control bg-canvas px-3"
        />
        <p id={`${id}-hint`} className="text-sm text-muted">
          {words.hint}
        </p>
      </div>
      <p role="status" className="text-sm text-secondary empty:hidden">
        {note !== "" ? note : typed === "" ? "" : words.found(shown.length)}
      </p>
      {shown.length === 0 ? (
        <p className="text-secondary">{words.none}</p>
      ) : (
        <div
          id={`${id}-list`}
          role="listbox"
          aria-label={words.title}
          className="max-h-[50dvh] overflow-y-auto"
        >
          {shown.map((entry, number) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the field above has the focus and takes every key
            <div
              key={entry.id}
              id={`${id}-${number}`}
              role="option"
              tabIndex={-1}
              aria-selected={number === chosen}
              onClick={() => void does(entry)}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-transparent px-3 py-1.5 hover:bg-elevated aria-selected:border-amber aria-selected:bg-amber-soft"
            >
              <Icon sign={entry.sign} className="text-muted" />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-1">{entry.name}</span>
                {entry.about !== "" && (
                  <span className="line-clamp-1 text-sm text-secondary">{entry.about}</span>
                )}
              </span>
              <span className="shrink-0 text-xs text-muted">{entry.kind}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const usageOf = ({ name, places }: CommandLine): string => [name, ...places].join(" ");

function useEntries(say: (note: string) => void): readonly Entry[] {
  const frame = useFrameWords();
  const words = frame.palette;
  const usual = useWords();
  const all = useStudioPages();
  const { language, theme, set } = useLayout();
  const { command } = useSigned();
  const { data: known } = useRead<Capabilities>("/capabilities");
  const { data: list } = useRead<RunList>("/runs?limit=50&origin_id=user");
  const asking = useAsking();

  return useMemo(() => {
    const opens = (path: string) => () => {
      go(path);
      return false;
    };
    const pages = all.map(
      ({ path, title, sign, commands = [] }): Entry => ({
        id: path,
        name: title[language],
        about: "",
        kind: words.page,
        sign,
        found: bare([title.el, title.en, ...commands].join(" ")),
        act: opens(path),
      }),
    );
    const runs = (list?.runs ?? []).map(
      (run): Entry => ({
        id: run.run_id,
        name: oneLine(run.goal, 120),
        about: [
          usual.states[stateOf(run, asking)] ?? run.state,
          ...(run.conversation === null ? [] : [oneLine(run.conversation, 60)]),
          oneLine(list?.projects[run.project_id] ?? "", 60),
        ].join(" · "),
        kind: words.run,
        sign: "text",
        found: bare(`${run.goal} ${run.conversation ?? ""} ${run.run_id}`),
        act: opens(runPath(run.run_id)),
      }),
    );
    const terminal = (known?.commands ?? []).map((one): Entry => {
      const page = all.find(({ commands = [] }) => commands.includes(one.name));
      const line = `${command} ${usageOf(one)}`;
      return {
        id: `command ${one.name}`,
        name: line,
        about: one.summary,
        kind: page === undefined ? words.command : page.title[language],
        sign: "command",
        found: bare(`${line} ${one.summary}`),
        act:
          page === undefined
            ? async () => {
                try {
                  await navigator.clipboard.writeText(`${command} ${one.name}`);
                  say(words.copied(`${command} ${one.name}`));
                } catch {
                  // intentionally ignored: the line stands there, so the person can still copy it
                  say(words.notCopied(`${command} ${one.name}`));
                }
                return true;
              }
            : opens(page.path),
      };
    });
    const acts: readonly Entry[] = [
      {
        id: "theme",
        name: theme === "dark" ? usual.toLight : usual.toDark,
        about: "",
        kind: words.act,
        sign: theme === "dark" ? "sun" : "moon",
        found: bare("theme colors dark light χρώματα σκούρα ανοιχτά"),
        act: () => {
          set({ theme: theme === "dark" ? "light" : "dark" });
          return false;
        },
      },
      {
        id: "computer",
        name: frame.computer.title,
        about: "",
        kind: words.act,
        sign: "computer",
        found: bare("computer hardware memory gpu load υπολογιστής μνήμη γραφικά φόρτος"),
        act: () => {
          useComputer.getState().show(true);
          return false;
        },
      },
      {
        id: "language",
        name: usual.otherLanguage,
        about: "",
        kind: words.act,
        sign: "words",
        found: bare("language english greek γλώσσα αγγλικά ελληνικά"),
        act: () => {
          set({ language: language === "el" ? "en" : "el" });
          return false;
        },
      },
    ];
    return [...pages, ...runs, ...acts, ...terminal];
  }, [all, asking, command, frame, known, language, list, say, set, theme, usual, words]);
}
