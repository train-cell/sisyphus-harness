/**
 * The voice (plan §13, docs/guides/VOICE.md): which engine is there and which is not, what speaks each language, whether ffmpeg is there, and
 * the sandbox the programs run in. Everything comes from the voice program's own status, which starts no engine and gives no sound. The test
 * sentence is spoken only after a press.
 */
import type { Capabilities, SiteVoice, SiteVoiceHearing, SiteVoiceSpeech } from "@harness/bff/wire";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Speak } from "../../run/speak.tsx";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Notice } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { FlagSwitch } from "./flag-switch.tsx";
import { reasonOf } from "./unavailable.ts";
import { useSettingsWords } from "./words.ts";

export default function VoicePage(_: PageProps) {
  const words = useSettingsWords();
  const status = useRead<SiteVoice>("/voice");
  const capabilities = useRead<Capabilities>("/capabilities");
  return (
    <Page title={words.voice.title} about={words.voice.about}>
      <div className="space-y-6">
        <Part title={words.voice.switches}>
          <div className="space-y-4">
            <FlagSwitch
              flagId="voice.hear"
              label={words.voice.hear}
              about={words.voice.hearAbout}
            />
            <FlagSwitch
              flagId="voice.speak"
              label={words.voice.speak}
              about={words.voice.speakAbout}
            />
          </div>
        </Part>
        <Part title={words.voice.hearing} about={words.voice.hearingAbout}>
          <Loaded found={status}>
            {(view) =>
              view.hearing.length === 0 ? (
                <Empty sign="dot" title={words.voice.none}>
                  {words.voice.noneHow}
                </Empty>
              ) : (
                <ul className="space-y-3">
                  {view.hearing.map((engine) => (
                    <HearingRow key={engine.name} engine={engine} />
                  ))}
                </ul>
              )
            }
          </Loaded>
        </Part>
        <Part title={words.voice.speaking} about={words.voice.speakingAbout}>
          <Loaded found={status}>{(view) => <SpeakingView speech={view.speech} />}</Loaded>
        </Part>
        <Part title={words.voice.sound} about={words.voice.soundAbout}>
          <Loaded found={status}>
            {(view) => (
              <div className="space-y-2">
                <p>{view.ffmpeg ? words.voice.ffmpegYes : words.voice.ffmpegNo}</p>
                <p>{words.voice.wall(exposed(view.wall))}</p>
              </div>
            )}
          </Loaded>
        </Part>
        <Part title={words.voice.speedTitle}>
          <p className="text-secondary">{words.voice.speedNone}</p>
        </Part>
        <Part title={words.voice.test} about={words.voice.testAbout}>
          <Loaded found={capabilities}>
            {(view) => <TestSentence reason={reasonOf(view, "POST", "/api/v1/voice/speak")} />}
          </Loaded>
        </Part>
      </div>
    </Page>
  );
}

function HearingRow({ engine }: { engine: SiteVoiceHearing }) {
  const words = useSettingsWords();
  return (
    <li className="space-y-2 rounded-md border border-subtle p-3">
      <p className="font-semibold">{exposed(engine.name)}</p>
      <p>
        {engine.missing === "" ? words.voice.present : words.voice.missing(exposed(engine.missing))}
      </p>
      {engine.license !== "" && (
        <p className="text-secondary">{words.voice.license(exposed(engine.license))}</p>
      )}
      <p className="text-secondary">
        {engine.is_checked ? words.voice.checked : words.voice.notChecked}
      </p>
    </li>
  );
}

/** Each engine with its state for each language, and under them which engine speaks each language. */
function SpeakingView({ speech }: { speech: readonly SiteVoiceSpeech[] }) {
  const words = useSettingsWords();
  const speaker = (language: "el" | "en"): SiteVoiceSpeech | undefined =>
    speech.find((engine) => engine[language] === "");
  const line = (language: "el" | "en", label: string): string => {
    const found = speaker(language);
    return found === undefined
      ? words.voice.speaksNone(label)
      : words.voice.speaksBy(label, exposed(found.name));
  };
  return (
    <div className="space-y-4">
      <ul className="space-y-3">
        {speech.map((engine) => (
          <li key={engine.name} className="space-y-2 rounded-md border border-subtle p-3">
            <p className="font-semibold">{exposed(engine.name)}</p>
            <Languages engine={engine} />
            {engine.license !== "" && (
              <p className="text-secondary">{words.voice.license(exposed(engine.license))}</p>
            )}
            <p className="text-secondary">
              {engine.is_checked ? words.voice.checked : words.voice.notChecked}
            </p>
          </li>
        ))}
      </ul>
      <div className="space-y-1">
        <p>{line("el", words.voice.el)}</p>
        <p>{line("en", words.voice.en)}</p>
      </div>
    </div>
  );
}

/** What an engine has for each language. The same sentence for both is said once, and a sentence for one says which one. */
function Languages({ engine }: { engine: SiteVoiceSpeech }) {
  const { voice } = useSettingsWords();
  if (engine.el === engine.en)
    return <p>{engine.el === "" ? voice.present : voice.missing(exposed(engine.el))}</p>;
  const line = (name: string, missing: string) =>
    missing === "" ? voice.speaks(name) : `${name}: ${voice.missing(exposed(missing))}`;
  return (
    <>
      <p>{line(voice.el, engine.el)}</p>
      <p>{line(voice.en, engine.en)}</p>
    </>
  );
}

/** The test sentence is spoken only after a press. It is said as an answer is: with the owner's switch, or with the reason why not. */
function TestSentence({ reason }: { reason: string | null }) {
  const words = useSettingsWords();
  if (reason === null)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p>{words.voice.testSentence}</p>
        <Speak text={words.voice.testSentence} label={words.voice.testHear} />
      </div>
    );
  return (
    <Notice tone="warn" sign="skip" title={words.voice.testNone}>
      <span lang="en">{exposed(reason)}</span>
    </Notice>
  );
}
