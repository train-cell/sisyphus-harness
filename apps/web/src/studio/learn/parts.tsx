/**
 * /learn/parts (plan §10.5; M7.4 R11): the plugins in use, on their way into use, not in use and in the archive, each with its state and its reason
 * in words, as the terminal's plugins command gives them. The page reads the plugins once and changes nothing: putting a plugin away or bringing it back is a
 * command of the Plugins page, with its own refusals.
 */

import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { changePath, linkTo } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import { useLayout } from "../../ui/layout.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { exposed } from "../../ui/text.ts";
import { LearnPage } from "./head.tsx";
import { useLearnWords } from "./words.ts";

/** The part of the answer of GET /api/v1/organs that this page shows: the plugins as the terminal gives them. */
interface Answer {
  readonly plugins:
    | { readonly kind: "unavailable"; readonly reason: string }
    | {
        readonly kind: "answered";
        readonly organs: readonly Plugin[];
        readonly coming?: readonly Coming[];
      };
}

/** A plugin that waits for its trial. The words and the command are those of the terminal. */
interface Coming {
  readonly organ_id: string;
  readonly candidate_id: string;
  readonly text: string;
  readonly command: string;
  readonly can_be_tried: boolean;
}

interface Plugin {
  readonly organ_id: string;
  readonly kind_text: string;
  readonly state: string;
  readonly state_text: string;
  readonly reason_text: string;
  readonly numbers: { readonly uses: number };
  /** Only an account that knows the state before this one says when the plugin came back. Without it the page says nothing about that. */
  readonly came_back_utc?: string;
}

export default function Parts(_: PageProps) {
  const words = useLearnWords();
  // The states and the reasons are the words of the terminal, and it says them in the language of the page.
  const language = useLayout((layout) => layout.language);
  // The engine of the terminal is started for each read of this address: it is asked once, not again by the focus of the window.
  const found = useRead<Answer>(`/organs?language=${language}`, { still: true });
  return (
    <LearnPage path="/learn/parts" about={words.parts.about}>
      <Loaded found={found}>
        {({ plugins }) =>
          plugins.kind === "unavailable" ? (
            <>
              <p className="text-sm">{words.parts.unavailable}</p>
              <p className="text-xs text-secondary">{exposed(plugins.reason)}</p>
            </>
          ) : plugins.organs.length === 0 && (plugins.coming ?? []).length === 0 ? (
            <Empty sign="skip" title={words.parts.none} />
          ) : (
            <>
              <Group
                title={words.parts.used}
                plugins={plugins.organs.filter(({ state }) => state === "active")}
              />
              <OnTheWay plugins={plugins.coming ?? []} />
              <Group
                title={words.parts.unused}
                plugins={plugins.organs.filter(
                  ({ state }) => state === "stale" || state === "lazy" || state === "disabled",
                )}
              />
              <Group
                title={words.parts.archived}
                plugins={plugins.organs.filter(({ state }) => state === "archived")}
              />
            </>
          )
        }
      </Loaded>
    </LearnPage>
  );
}

/** Nothing here begins a trial: it takes hours, so the person begins it where they can watch and stop it. */
function OnTheWay({ plugins }: { plugins: readonly Coming[] }) {
  const words = useLearnWords().parts;
  if (plugins.length === 0) return null;
  return (
    <section aria-label={words.coming} className="space-y-2">
      <h2 className="text-lg font-semibold">{words.coming}</h2>
      <p className="text-sm text-secondary">{words.comingAbout}</p>
      <ul className="divide-y divide-subtle">
        {plugins.map((one) => (
          <li key={one.candidate_id} className="space-y-1 py-3">
            <p className="break-words text-sm font-semibold">{exposed(one.organ_id)}</p>
            <p className="text-sm">{one.can_be_tried ? words.waits : words.stuck}</p>
            <p className="text-sm text-secondary">{exposed(one.text)}</p>
            <p className="text-sm text-secondary">
              {one.can_be_tried ? words.beginNow : words.takeBack}{" "}
              <code className="break-words">{exposed(one.command)}</code>
            </p>
            <a {...linkTo(changePath(one.candidate_id))} className="underline underline-offset-4">
              {words.seeChange(exposed(one.organ_id))}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Group({ title, plugins }: { title: string; plugins: readonly Plugin[] }) {
  const words = useLearnWords();
  const format = useFormat();
  if (plugins.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <ul className="divide-y divide-subtle">
        {plugins.map((plugin) => (
          <li key={plugin.organ_id} className="space-y-1 py-3">
            <p className="text-sm font-semibold">{exposed(plugin.kind_text)}</p>
            <p className="text-sm">{plugin.state_text}</p>
            <p className="text-sm text-secondary">{plugin.reason_text}</p>
            {plugin.came_back_utc !== undefined && (
              <p className="text-sm text-secondary">
                {words.parts.cameBack(format.time(plugin.came_back_utc))}
              </p>
            )}
            <p className="text-xs text-secondary">{words.parts.uses(plugin.numbers.uses)}</p>
            <p className="text-xs text-secondary">
              <code>{exposed(plugin.organ_id)}</code>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
