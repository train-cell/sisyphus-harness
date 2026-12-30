/**
 * One finding of the doctor, as the overview and the diagnosis show it. The doctor speaks English. In another language the page says the
 * same under the key of the sentence, with the values that it is about. What stays as it was written is marked with its language: the
 * message of an error, and a reason that only the program that has found it can say.
 */
import type { DoctorWords, SiteDoctor } from "@harness/bff/wire";
import { State } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Check = SiteDoctor["checks"][number];
/** What the page shows below the words, whichever sentence it is. */
interface Shown {
  readonly commands?: readonly string[];
  readonly detail?: string;
}

const SIGN = { ok: "check", limited: "ask", missing: "warn" } as const;
const TONE = { ok: "good", limited: "warn", missing: "bad" } as const;

export function FindingLine({ check }: { check: Check }) {
  const { diagnosis } = useSettingsWords();
  const { sentences } = diagnosis;
  // A check that broke has a key of its own, whichever check it is. It has a message and no values.
  const isFailed = check.key.endsWith(".failed");
  const said = isFailed ? diagnosis.failed : wordsOf(sentences, check.key, check.values);
  const next = isFailed
    ? diagnosis.failedNext
    : wordsOf(sentences, check.next_key ?? "", check.values);
  const { commands = [], detail } = (check.values ?? {}) as Shown;
  return (
    <li className="space-y-2 rounded-md border border-subtle p-3">
      <p className="font-semibold">{diagnosis.names[check.id] ?? exposedName(check.name)}</p>
      <p>
        <State sign={SIGN[check.state]} tone={TONE[check.state]}>
          {diagnosis.states[check.state]}
        </State>
      </p>
      <Sentence said={said} written={check.says} />
      {(isFailed || (said !== undefined && detail !== undefined)) && (
        <Written text={detail ?? check.says} />
      )}
      {check.next !== undefined && (
        <div className="space-y-2 text-secondary">
          <p className="font-semibold">{diagnosis.next}</p>
          <Sentence said={next} written={check.next} />
          {next !== undefined &&
            commands.map((command) => (
              <code key={command} className="block break-words">
                {exposed(command)}
              </code>
            ))}
        </div>
      )}
    </li>
  );
}

/** The words of the page, or else those of the doctor. */
function Sentence({ said, written }: { said: string | undefined; written: string }) {
  return said === undefined ? (
    <Written text={written} />
  ) : (
    <p className="break-words">{exposed(said)}</p>
  );
}

/** What a program wrote, in English. A name in it can have letters of another language, and the sentence is English all the same. */
function Written({ text }: { text: string }) {
  return (
    <p lang="en" className="break-words">
      {exposed(text)}
    </p>
  );
}

/** Which values a sentence has, its key says: `DoctorWords` has checked that its words take the same ones. */
function wordsOf(
  sentences: Readonly<Partial<DoctorWords>>,
  key: string,
  values: Check["values"],
): string | undefined {
  const say = (sentences as Readonly<Record<string, string | ((values: unknown) => string)>>)[key];
  return typeof say === "function" ? say(values) : say;
}
