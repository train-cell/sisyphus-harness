/**
 * The channel to the owner's own WhatsApp (plan §13, H14 P4): its switch, how it stands, and the pairing of the phone. The page opens no
 * connection by itself. A pairing begins only after the owner has read what it means and has said yes; its code is shown for as long as it
 * counts, and goes with it. What the owner does by hand (the library, the way back) stands here as the command to type.
 */
import type { WhatsAppPairing, WhatsAppStatus } from "@harness/bff/wire";
import { useState } from "react";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Button, CommandLine, Fact, Facts, Notice, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { FlagSwitch } from "./flag-switch.tsx";
import { PairingPicture } from "./qr.tsx";
import { useSettingsWords } from "./words.ts";

const STATUS = "/gateways/whatsapp/status";
/** A code counts for about twenty seconds, so a new one has to be here soon. */
const PAIRING_LOOK_MS = 1_500;
const FLAG = "gateway.whatsapp";

export function WhatsApp() {
  const words = useSettingsWords().whatsapp;
  const [isPairing, setPairing] = useState(false);
  const found = useRead<WhatsAppStatus>(STATUS, isPairing ? { every: PAIRING_LOOK_MS } : {});
  const isUnderWay = found.data?.pairing?.state === "waiting";
  if (found.data !== undefined && isUnderWay !== isPairing) setPairing(isUnderWay);
  return (
    <div className="space-y-4">
      <Notice tone="warn" sign="warn" title={words.risk} />
      <FlagSwitch flagId={FLAG} label={words.turnOn} about={words.turnOnAbout} also={[STATUS]} />
      <Loaded found={found}>{(status) => <Standing status={status} />}</Loaded>
    </div>
  );
}

function Standing({ status }: { status: WhatsAppStatus }) {
  const words = useSettingsWords().whatsapp;
  const format = useFormat();
  const { library, library_version: version } = status;
  const stands = !status.on
    ? "off"
    : !status.paired
      ? "notPaired"
      : status.connected
        ? "connected"
        : "waiting";
  return (
    <div className="space-y-4">
      <State
        sign={stands === "connected" ? "check" : "dot"}
        tone={stands === "connected" ? "good" : "quiet"}
      >
        {words.states[stands]}
      </State>
      <Facts>
        <Fact name={words.numbers}>{status.numbers ? words.given : words.notGiven}</Fact>
        <Fact name={words.library}>
          {words.libraries[library]}
          {version !== null && ` (${exposed(version)})`}
        </Fact>
        <Fact name={words.approvals}>
          {status.answers_for_owner ? words.answers : words.answersNot}
        </Fact>
        <Fact name={words.waits}>{format.number(status.waiting)}</Fact>
      </Facts>
      {status.numbers_problem !== null && (
        <Notice tone="warn" sign="warn" title={words.numbersWrong}>
          <span lang="en">{exposed(status.numbers_problem)}</span>
        </Notice>
      )}
      <Pairing status={status} />
    </div>
  );
}

function Pairing({ status }: { status: WhatsAppStatus }) {
  const words = useSettingsWords().whatsapp;
  const { command } = useSigned();
  const begin = useChange<object, { pairing: WhatsAppPairing }>({
    ...{ method: "POST", path: "/gateways/whatsapp/pair", touches: [STATUS] },
  });
  const { pairing } = status;
  if (pairing?.state === "waiting") return <Code pairing={pairing} />;
  const said = pairing === null ? null : words.ends[pairing.state];
  return (
    <div className="space-y-3">
      <p role="status" className="empty:hidden">
        {said}
      </p>
      {status.paired ? (
        <div className="space-y-1">
          <p className="text-secondary">{words.removeAbout}</p>
          <CommandLine>{`${command} gateway whatsapp remove`}</CommandLine>
        </div>
      ) : !status.on ? (
        <p className="text-secondary">{words.first.on}</p>
      ) : status.library !== "installed" ? (
        <div className="space-y-1">
          <p>{words.first.library}</p>
          <CommandLine>{exposed(status.library_command)}</CommandLine>
        </div>
      ) : (
        <ConsequenceButton
          change={begin}
          body={{}}
          look="main"
          title={words.pairTitle}
          about={
            <>
              <p>{words.pairAbout}</p>
              <p>{words.risk}</p>
            </>
          }
          yes={words.pairYes}
        >
          {words.pair}
        </ConsequenceButton>
      )}
    </div>
  );
}

/** The code, for as long as the pairing goes on. The library gives a new one every few seconds, and the page shows the newest. */
function Code({ pairing }: { pairing: WhatsAppPairing }) {
  const words = useSettingsWords().whatsapp;
  const format = useFormat();
  const stop = useChange<object, unknown>({
    ...{ method: "POST", path: "/gateways/whatsapp/pair", touches: [STATUS] },
  });
  return (
    <div className="space-y-3 rounded-md border border-subtle p-3">
      <p role="status">{pairing.code === null ? words.codeComes : words.scan}</p>
      {pairing.code !== null && <PairingPicture text={pairing.code} label={words.picture} />}
      <p className="text-secondary">{words.until(format.time(pairing.until_utc))}</p>
      <Button isBusy={stop.state.at === "sending"} onClick={() => void stop.send({ stop: true })}>
        {words.stop}
      </Button>
      <Outcome state={stop.state} />
    </div>
  );
}
