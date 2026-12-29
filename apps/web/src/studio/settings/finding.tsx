/**
 * One finding of the doctor, as the overview and the diagnosis show it. The doctor speaks English. In another language the page says the
 * same under the key of the sentence, and the sentence itself stands below when it has a value that the words do not have: a version, a
 * path, a name or a command to type.
 */
import type { SiteDoctor } from "@harness/bff/wire";
import { State } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Check = SiteDoctor["checks"][number];

const SIGN = { ok: "check", limited: "ask", missing: "warn" } as const;
const TONE = { ok: "good", limited: "warn", missing: "bad" } as const;

/** Sentences without a value: the words of the page say the whole of them. */
const WHOLE = new Set([
  "node.too_old.next",
  "git.missing",
  "git.missing.next",
  "git.late",
  "git.late.next",
  "kernel.not_built",
  "kernel.not_start.next",
  "kernel.late",
  "kernel.late.next",
  "sandbox.late",
  "sandbox.late.next",
  "sandbox.works",
  "sandbox.none.next",
  "programs.ok",
  "home.not_folder.next",
  "home.no_place.next",
  "code.wrong.next",
  "code.folder.next",
  "space.low.next",
  "switches.off_first",
  "own_parts.none",
  "own_parts.in_order",
  "network.environment.next",
  "network.key",
  "network.wrong.next",
  "network.certificates",
  "models.none",
  "models.no_server",
  "ability.no_model",
  "ability.unmeasured",
  "keys.none_needed",
  "keys.none_stored",
]);

export function FindingLine({ check }: { check: Check }) {
  const { diagnosis } = useSettingsWords();
  return (
    <li className="space-y-2 rounded-md border border-subtle p-3">
      <p className="font-semibold">{diagnosis.names[check.id] ?? exposedName(check.name)}</p>
      <p>
        <State sign={SIGN[check.state]} tone={TONE[check.state]}>
          {diagnosis.states[check.state]}
        </State>
      </p>
      <Sentence sentence={check.key} english={check.says} />
      {check.next !== undefined && (
        <div className="text-secondary">
          <p className="font-semibold">{diagnosis.next}</p>
          <Sentence sentence={check.next_key ?? ""} english={check.next} />
        </div>
      )}
    </li>
  );
}

function Sentence({ sentence, english }: { sentence: string; english: string }) {
  const { diagnosis } = useSettingsWords();
  const said = diagnosis.sentences[sentence] ?? failedIn(sentence, diagnosis);
  return (
    <>
      {said !== undefined && <p>{said}</p>}
      {!(said !== undefined && WHOLE.has(sentence)) && (
        <p lang="en" className="break-words">
          {exposed(english)}
        </p>
      )}
    </>
  );
}

/** A check that broke has a key of its own, whichever check it is. */
function failedIn(
  sentence: string,
  words: { readonly failed: string; readonly failedNext: string },
): string | undefined {
  if (sentence.endsWith(".failed")) return words.failed;
  return sentence.endsWith(".failed.next") ? words.failedNext : undefined;
}
