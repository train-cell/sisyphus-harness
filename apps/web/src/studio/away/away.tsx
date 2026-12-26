/**
 * Away mode (plan §13, Appendix C `POST /away`): whether it is on and until when, and the one button that switches it. The kernel holds the mode
 * and keeps the computer awake; the page shows only what the kernel has said, also after a press.
 */
import type { MethodResults } from "@harness/protocol";
import { useState } from "react";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { Choice, TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Fact, Facts, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { Program } from "./program.tsx";
import { useAwayWords } from "./words.ts";

type Away = MethodResults["kernel.away_mode_status"];
type Wish =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly until_utc: string;
      readonly reason: string;
      readonly may_run: Away["may_run"];
      readonly max_cost_usd?: number;
    };

const AWAY = "/away";
const HOURS = ["1", "4", "10", "24", "72", "167"] as const;
const WORK = { cron: ["cron"], all: ["cron", "trials"], none: [] } as const;
type Work = keyof typeof WORK;

const HOUR_MS = 3_600_000;
const STEP_MS = 300_000;
/** On five minutes, so that a second press after a lost answer is the same wish and not a new one. */
const endAfter = (hours: number): string =>
  new Date(Math.ceil((Date.now() + hours * HOUR_MS) / STEP_MS) * STEP_MS).toISOString();

const useSwitch = () => useChange<Wish, Away>({ method: "POST", path: AWAY, touches: [AWAY] });

export default function AwayPage(_: PageProps) {
  const words = useAwayWords();
  const found = useRead<Away>(AWAY);
  // One change for both ways: what was said about the last press stays when the page has another form after it.
  const change = useSwitch();
  return (
    <Page title={words.title} about={words.about}>
      <Loaded found={found}>
        {(away) => (
          <>
            <Part title={words.now}>
              <Now away={away} />
              {away.is_on && <Back change={change} />}
              {!away.is_on && <Outcome state={change.state} />}
            </Part>
            {!away.is_on && (
              <Part title={words.begin}>
                <Begin change={change} />
              </Part>
            )}
          </>
        )}
      </Loaded>
      <Part title={words.program}>
        <Program />
      </Part>
    </Page>
  );
}

function Now({ away }: { away: Away }) {
  const words = useAwayWords();
  const format = useFormat();
  if (!away.is_on)
    return (
      <div className="space-y-1">
        <State sign="dot" tone="quiet">
          {words.off}
        </State>
        {away.ended !== null && <p className="text-secondary">{words.ended[away.ended]}</p>}
      </div>
    );
  return (
    <div className="space-y-4">
      <State sign="moon" tone="good">
        {words.on(format.time(away.until_utc ?? ""))}
      </State>
      <Facts>
        <Fact name={words.awake}>
          {away.keeps_awake ? (
            words.awakeYes
          ) : (
            <State sign="warn" tone="warn">
              {words.awakeNo}
            </State>
          )}
        </Fact>
        {away.since_utc !== null && <Fact name={words.since}>{format.time(away.since_utc)}</Fact>}
        {away.reason !== null && <Fact name={words.reason}>{exposed(away.reason)}</Fact>}
        <Fact name={words.mayRun}>
          {away.may_run.length === 0
            ? words.nothing
            : away.may_run.map((work) => words.works[work] ?? work).join(" · ")}
        </Fact>
        <Fact name={words.money}>
          {away.max_cost_usd === null ? words.noLimit : format.money(away.max_cost_usd)}
        </Fact>
        {away.max_tokens !== null && (
          <Fact name={words.tokens}>{format.number(away.max_tokens)}</Fact>
        )}
      </Facts>
    </div>
  );
}

/** Nothing is lost by it, so nobody is asked twice. */
function Back({ change }: { change: ReturnType<typeof useSwitch> }) {
  const words = useAwayWords();
  const shared = useWords();
  const isBusy = change.state.at === "sending";
  return (
    <div className="space-y-3">
      <Button
        look="main"
        sign="person"
        isBusy={isBusy}
        onClick={() => void change.send({ enabled: false })}
      >
        {isBusy ? shared.sent.sending : words.back}
      </Button>
      <Outcome state={change.state} />
    </div>
  );
}

/** `2`, `0.50` or `0,50`. Null for no amount, and undefined for something else. */
function dollars(text: string): number | null | undefined {
  const plain = text.trim().replace(",", ".");
  if (plain === "") return null;
  return /^\d{1,6}(?:\.\d{1,4})?$/.test(plain) ? Number(plain) : undefined;
}

function Begin({ change }: { change: ReturnType<typeof useSwitch> }) {
  const words = useAwayWords();
  const format = useFormat();
  const [hours, setHours] = useState<(typeof HOURS)[number]>("10");
  const [reason, setReason] = useState("");
  const [work, setWork] = useState<Work>("cron");
  const [most, setMost] = useState("");
  const [isPressed, setPressed] = useState(false);
  const cost = dollars(most);
  const isReady = reason.trim() !== "" && cost !== undefined;
  const until_utc = endAfter(Number(hours));
  return (
    <div className="max-w-prose space-y-4">
      <Choice
        label={words.howLong}
        value={hours}
        options={HOURS.map((one) => [one, words.hours[one]] as const)}
        onChange={setHours}
      />
      <TextField
        label={words.why}
        hint={words.whyHint}
        value={reason}
        onChange={setReason}
        problem={isPressed && reason.trim() === "" ? words.whyMissing : null}
      />
      <Choice
        label={words.what}
        value={work}
        options={(Object.keys(WORK) as Work[]).map((one) => [one, words.choices[one]] as const)}
        onChange={setWork}
      />
      <TextField
        label={words.most}
        hint={words.mostHint}
        value={most}
        onChange={setMost}
        problem={cost === undefined ? words.mostWrong : null}
      />
      {isReady ? (
        <ConsequenceButton
          change={change}
          body={{
            ...{ enabled: true, until_utc, reason: reason.trim(), may_run: [...WORK[work]] },
            ...(cost === null ? {} : { max_cost_usd: cost }),
          }}
          look="main"
          sign="moon"
          title={words.askTitle(format.time(until_utc))}
          about={<p>{words.askAbout}</p>}
          yes={words.yes}
        >
          {words.begin}
        </ConsequenceButton>
      ) : (
        <Button look="main" sign="moon" onClick={() => setPressed(true)}>
          {words.begin}
        </Button>
      )}
    </div>
  );
}
