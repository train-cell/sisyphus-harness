/**
 * The devices that are paired with this computer (plan Appendix C, H13): the list, the withdrawal of one, and the words that pair a phone.
 * The words are shown once and count for two minutes. A phone that is withdrawn sees nothing more within seconds. Without the home-network
 * address of this server the words are not offered, and the page says how to start it.
 */

import type { Capabilities } from "@harness/bff/wire";
import { useEffect, useState } from "react";
import { useChange } from "../../api/change.ts";
import { change, isSignedOut } from "../../api/client.ts";
import { useRead, useReadAgain } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { Switch } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Notice, Wrong } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { reasonOf } from "./unavailable.ts";
import { useSettingsWords } from "./words.ts";

interface Device {
  readonly device_id: string;
  readonly name: string;
  readonly paired_at: string;
  readonly acts_for_owner: boolean;
}

interface Offer {
  readonly words: string;
  readonly expires_at: string;
}

export default function DevicesPage(_: PageProps) {
  const words = useSettingsWords();
  return (
    <Page title={words.devices.title} about={words.devices.about}>
      <div className="space-y-6">
        <Part title={words.devices.listTitle}>
          <Paired />
        </Part>
        <Part title={words.devices.pairTitle} about={words.devices.pairAbout}>
          <PairWords />
        </Part>
      </div>
    </Page>
  );
}

function Paired() {
  const words = useSettingsWords();
  const again = useReadAgain();
  const found = useRead<{ devices: readonly Device[] }>("/devices");
  // Said here, because the row of the device goes away with it.
  const [told, setTold] = useState("");
  return (
    <div className="space-y-3">
      <p role="status" className="empty:hidden">
        {told}
      </p>
      <Loaded found={found}>
        {(view) =>
          view.devices.length === 0 ? (
            <Empty sign="dot" title={words.devices.none} />
          ) : (
            <ul className="space-y-3">
              {view.devices.map((device) => (
                <DeviceRow key={device.device_id} device={device} tell={setTold} />
              ))}
            </ul>
          )
        }
      </Loaded>
      <Button isSmall onClick={() => void again(["/devices"])}>
        {words.devices.refresh}
      </Button>
    </div>
  );
}

function DeviceRow({ device, tell }: { device: Device; tell: (text: string) => void }) {
  const words = useSettingsWords();
  const format = useFormat();
  const withdraw = useChange<object, unknown>({
    method: "DELETE",
    path: `/devices/${encodeURIComponent(device.device_id)}`,
    touches: ["/devices"],
    onDone: () => tell(words.devices.withdrawn(exposed(device.name))),
  });
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold">{exposed(device.name)}</p>
      <p>{device.acts_for_owner ? words.devices.acts : words.devices.reads}</p>
      <p className="text-secondary">{words.devices.paired(format.time(device.paired_at))}</p>
      <ConsequenceButton
        change={withdraw}
        body={{}}
        title={words.devices.withdrawTitle(exposed(device.name))}
        about={words.devices.withdrawAbout}
        yes={words.devices.withdrawYes}
      >
        {words.devices.withdraw}
      </ConsequenceButton>
    </li>
  );
}

/** The words of a device to be paired. Without the home-network address the server does not offer the route, and the page says how to start it. */
function PairWords() {
  const capabilities = useRead<Capabilities>("/capabilities");
  return (
    <Loaded found={capabilities}>
      {(view) => <Words reason={reasonOf(view, "POST", "/api/v1/devices/pair")} />}
    </Loaded>
  );
}

function Words({ reason }: { reason: string | null }) {
  const words = useSettingsWords();
  const format = useFormat();
  const [acting, setActing] = useState(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [isAsking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);
  const [isOver, setOver] = useState(false);

  // The words go away when their time is over, so nobody types words that no longer count.
  useEffect(() => {
    if (offer === null) return;
    const left = Date.parse(offer.expires_at) - Date.now();
    const timer = setTimeout(
      () => {
        setOffer(null);
        setOver(true);
      },
      Math.max(0, left),
    );
    return () => clearTimeout(timer);
  }, [offer]);

  if (reason !== null)
    return (
      <Notice tone="warn" sign="skip" title={words.devices.noHome}>
        <span lang="en">{exposed(reason)}</span>
      </Notice>
    );

  return (
    <div className="space-y-3">
      <Switch
        label={words.devices.acting}
        about={words.devices.actingAbout}
        isOn={acting}
        onChange={(next) => {
          setActing(next);
          // The words on the screen were made with the other answer.
          setOffer(null);
        }}
      />
      <Button
        look="main"
        isBusy={isAsking}
        onClick={() => {
          setAsking(true);
          setRefusal(null);
          setOver(false);
          // A pairing is an invitation, which the kernel does not keep as a change: it carries no command id.
          change<Offer>("POST", "/devices/pair", { acts_for_owner: acting })
            .then((made) => setOffer(made))
            .catch((error: unknown) => setRefusal(error))
            .finally(() => setAsking(false));
        }}
      >
        {words.devices.make}
      </Button>
      {refusal !== null && !isSignedOut(refusal) && (
        <Wrong error={refusal} title={words.common.refused} />
      )}
      <p role="status" className="empty:hidden">
        {isOver ? words.devices.wordsOver : ""}
      </p>
      {offer !== null && (
        <div className="space-y-2 rounded-md border border-subtle p-3">
          <p>{words.devices.wordsOnce}</p>
          <code className="block break-words font-mono text-lg">{offer.words}</code>
          <p className="text-secondary">{words.devices.until(format.time(offer.expires_at))}</p>
        </div>
      )}
    </div>
  );
}
