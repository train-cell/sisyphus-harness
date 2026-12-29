/**
 * The devices that are paired with this computer (plan Appendix C, H13): the list, the withdrawal of one, and the words that pair a phone.
 * The words are shown once and count for two minutes. A phone that is withdrawn sees nothing more within seconds. Without the home-network
 * address of this server the words are not offered, and the page says how to start it.
 */

import type { Capabilities, WhatsAppStatus } from "@harness/bff/wire";
import { useEffect, useState } from "react";
import { useChange } from "../../api/change.ts";
import { change, get, isSignedOut } from "../../api/client.ts";
import { useRead, useReadAgain } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { Switch } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Notice, Wrong } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { PairingPicture, pairingAddress } from "./qr.tsx";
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
  /** Where the phone opens its page, or null when the server does not know it. */
  readonly address: string | null;
  /** The devices that were paired when the words were made. A device that is not among them has paired with the words. */
  readonly known: readonly string[];
}

/** While words count, the list is read this often, so that a phone which pairs is seen without a reload. */
const PAIR_LOOK_MS = 3_000;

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
  // Without the plugin of the channel there is no such device, and the list needs nothing of it.
  const channel = useRead<WhatsAppStatus>("/gateways/whatsapp/status");
  const alone = channel.data?.device_without_phone ?? null;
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
                <DeviceRow
                  key={device.device_id}
                  device={device}
                  hasPhone={device.device_id !== alone}
                  tell={setTold}
                />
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

function DeviceRow({
  device,
  hasPhone,
  tell,
}: {
  device: Device;
  hasPhone: boolean;
  tell: (text: string) => void;
}) {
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
      <p>
        {!device.acts_for_owner
          ? words.devices.reads
          : hasPhone
            ? words.devices.acts
            : words.devices.noPhone}
      </p>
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
  const reread = useReadAgain();
  const [acting, setActing] = useState(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [isAsking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);
  const [isOver, setOver] = useState(false);
  const [isPaired, setPaired] = useState(false);

  // While the words count, the list is read again. A device that was not there when the words were made has paired with them: the words
  // go away, and the list is read again so that the phone is shown without a reload.
  useEffect(() => {
    if (offer === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      get<{ devices: readonly Device[] }>("/devices")
        .then((view) => {
          if (!alive) return;
          if (view.devices.some((device) => !offer.known.includes(device.device_id))) {
            setOffer(null);
            setPaired(true);
            void reread(["/devices"]);
            return;
          }
          timer = setTimeout(look, PAIR_LOOK_MS);
        })
        .catch(() => {
          if (alive) timer = setTimeout(look, PAIR_LOOK_MS);
        });
    };
    look();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [offer, reread]);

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

  // The server's own reason is in English and for the API. The page says the same thing in the language of the page.
  if (reason !== null) return <Notice tone="warn" sign="skip" title={words.devices.noHome} />;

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
          setPaired(false);
          change<Omit<Offer, "known">>("POST", "/devices/pair", {
            acts_for_owner: acting,
          })
            .then(async (made) => {
              // The phone cannot pair before the words exist, so the devices listed now are the ones that were there before it.
              const listed = await get<{ devices: readonly Device[] }>("/devices");
              setOffer({ ...made, known: listed.devices.map((device) => device.device_id) });
            })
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
      <p role="status" className="empty:hidden">
        {isPaired ? words.devices.pairedNow : ""}
      </p>
      {offer !== null && (
        <div className="space-y-2 rounded-md border border-subtle p-3">
          {offer.address !== null && (
            <>
              <p>{words.devices.scan}</p>
              <PairingPicture
                text={pairingAddress(offer.address, offer.words)}
                label={words.devices.picture}
              />
              <p>
                {words.devices.orOpen}{" "}
                <span className="block break-all font-mono">{exposed(offer.address)}</span>
              </p>
            </>
          )}
          <p>{words.devices.wordsOnce}</p>
          <code className="block break-words font-mono text-lg">{offer.words}</code>
          <p className="text-secondary">{words.devices.until(format.time(offer.expires_at))}</p>
        </div>
      )}
    </div>
  );
}
