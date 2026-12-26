/**
 * /learn/parts (plan §10.5; M7.4 R11): the plugins in use, not in use and in the archive, each with its state and its reason in words, as the
 * terminal's plugins command gives them. The page reads the plugins once and changes nothing: putting a plugin away or bringing it back is a
 * command of the Plugins page, with its own refusals.
 */

import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { exposed } from "../../ui/text.ts";
import { LearnPage } from "./head.tsx";
import { useLearnWords } from "./words.ts";

/** The part of the answer of GET /api/v1/organs that this page shows: the plugins as the terminal gives them. */
interface Answer {
  readonly plugins:
    | { readonly kind: "unavailable"; readonly reason: string }
    | { readonly kind: "answered"; readonly organs: readonly Plugin[] };
}

interface Plugin {
  readonly organ_id: string;
  readonly kind_text: string;
  readonly state: string;
  readonly state_text: string;
  readonly reason_text: string;
  readonly numbers: { readonly uses: number };
}

export default function Parts(_: PageProps) {
  const words = useLearnWords();
  // The engine of the terminal is started for each read of this address: it is asked once, not again by the focus of the window.
  const found = useRead<Answer>("/organs", { still: true });
  return (
    <LearnPage path="/learn/parts" about={words.parts.about}>
      <Loaded found={found}>
        {({ plugins }) =>
          plugins.kind === "unavailable" ? (
            <>
              <p className="text-sm">{words.parts.unavailable}</p>
              <p className="text-xs text-secondary">{exposed(plugins.reason)}</p>
            </>
          ) : plugins.organs.length === 0 ? (
            <Empty sign="skip" title={words.parts.none} />
          ) : (
            <>
              <Group
                title={words.parts.used}
                plugins={plugins.organs.filter(({ state }) => state === "active")}
              />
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

function Group({ title, plugins }: { title: string; plugins: readonly Plugin[] }) {
  const words = useLearnWords();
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
