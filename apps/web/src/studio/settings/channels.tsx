/**
 * Channels and webhooks (plan §14, §13, §16.3): the ways in which messages reach this computer. WhatsApp is not built in this version, so it
 * says that it is not connected, and why. A phone is paired only when the person asks for its words, and it is listed once a phone has typed
 * them. A webhook is added with its name and event, and its secret is shown once. The page starts nothing.
 */

import type { Capabilities } from "@harness/bff/wire";
import { useEffect, useState } from "react";
import { useChange } from "../../api/change.ts";
import { ApiFailed, change, isSignedOut } from "../../api/client.ts";
import { useRead, useReadAgain } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { Switch, TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Fact, Facts, Notice, Wrong } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { reasonOf } from "./unavailable.ts";
import { useSettingsWords } from "./words.ts";

interface Phone {
  readonly device_id: string;
  readonly name: string;
  readonly paired_at: string;
  readonly acts_for_owner: boolean;
}

interface Webhook {
  readonly name: string;
  readonly event: string;
  readonly has_secret: boolean;
  readonly waiting: number;
}

interface Offer {
  readonly words: string;
  readonly expires_at: string;
}

interface Added {
  readonly name: string;
  readonly event: string;
  readonly path: string;
  readonly value: string | null;
}

export default function ChannelsPage(_: PageProps) {
  const words = useSettingsWords();
  const capabilities = useRead<Capabilities>("/capabilities");
  return (
    <Page title={words.channels.title} about={words.channels.about}>
      <div className="space-y-6">
        <Part title={words.channels.whatsapp}>
          <Loaded found={capabilities}>
            {(view) => {
              const reason = reasonOf(view, "GET", "/api/v1/gateways/whatsapp/status");
              return (
                <div className="space-y-3">
                  <p className="text-lg font-semibold">{words.channels.whatsappState}</p>
                  <p className="text-secondary">{words.channels.whatsappAbout}</p>
                  {reason !== null && <p lang="en">{exposed(reason)}</p>}
                  <Notice tone="warn" sign="skip" title={words.channels.whatsappRisk} />
                </div>
              );
            }}
          </Loaded>
        </Part>
        <Part title={words.channels.phones} about={words.channels.phonesAbout}>
          <Phones />
          <Part title={words.channels.pair} about={words.channels.pairAbout}>
            <PairPhone />
          </Part>
        </Part>
        <Part title={words.channels.webhooks} about={words.channels.webhooksAbout}>
          <Webhooks />
          <Part title={words.channels.add} about={words.channels.addAbout}>
            <AddWebhook />
          </Part>
        </Part>
      </div>
    </Page>
  );
}

function Phones() {
  const words = useSettingsWords();
  const again = useReadAgain();
  const found = useRead<{ devices: readonly Phone[] }>("/devices");
  // Said here, because the row of the phone goes away with it.
  const [told, setTold] = useState("");
  return (
    <div className="space-y-3">
      <p role="status" className="empty:hidden">
        {told}
      </p>
      <Loaded found={found}>
        {(view) =>
          view.devices.length === 0 ? (
            <Empty sign="dot" title={words.channels.phonesNone} />
          ) : (
            <ul className="space-y-3">
              {view.devices.map((phone) => (
                <PhoneRow key={phone.device_id} phone={phone} tell={setTold} />
              ))}
            </ul>
          )
        }
      </Loaded>
      <Button isSmall onClick={() => void again(["/devices"])}>
        {words.channels.again}
      </Button>
    </div>
  );
}

function PhoneRow({ phone, tell }: { phone: Phone; tell: (text: string) => void }) {
  const words = useSettingsWords();
  const format = useFormat();
  const take = useChange<object, unknown>({
    method: "DELETE",
    path: `/devices/${encodeURIComponent(phone.device_id)}`,
    touches: ["/devices"],
    onDone: () => tell(words.channels.taken(exposed(phone.name))),
  });
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold">{exposed(phone.name)}</p>
      <p>{phone.acts_for_owner ? words.channels.acts : words.channels.reads}</p>
      <p className="text-secondary">{words.channels.paired(format.time(phone.paired_at))}</p>
      <ConsequenceButton
        change={take}
        body={{}}
        title={words.channels.takeTitle(exposed(phone.name))}
        about={words.channels.takeAbout}
        yes={words.channels.takeYes}
      >
        {words.channels.takeAway}
      </ConsequenceButton>
    </li>
  );
}

/** The words of a phone that is to be paired. The words are shown once; the phone is listed only after it has typed them. Without the home
 * address of this server the route is not offered: the page says so, with the server's own sentence, and shows no button. */
function PairPhone() {
  const capabilities = useRead<Capabilities>("/capabilities");
  return (
    <Loaded found={capabilities}>
      {(view) => <PairWords reason={reasonOf(view, "POST", "/api/v1/devices/pair")} />}
    </Loaded>
  );
}

function PairWords({ reason }: { reason: string | null }) {
  const words = useSettingsWords();
  const format = useFormat();
  const [acting, setActing] = useState(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [isAsking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);
  const [isOver, setOver] = useState(false);
  // The words go when their time is over: nobody has to type words that no longer count.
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
      <Notice tone="warn" sign="skip" title={words.channels.pairNoHome}>
        <span lang="en">{exposed(reason)}</span>
      </Notice>
    );
  return (
    <div className="space-y-3">
      <Switch
        label={words.channels.acting}
        about={words.channels.actingAbout}
        isOn={acting}
        onChange={(next) => {
          setActing(next);
          // The words that are shown were made with the other answer.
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
        {words.channels.makeWords}
      </Button>
      {refusal !== null && !isSignedOut(refusal) && (
        <Wrong error={refusal} title={words.common.refused} />
      )}
      <p role="status" className="empty:hidden">
        {isOver ? words.channels.wordsOver : ""}
      </p>
      {offer !== null && (
        <div className="space-y-2 rounded-md border border-subtle p-3">
          <p>{words.channels.wordsOnce}</p>
          <code className="block break-words font-mono text-lg">{offer.words}</code>
          <p className="text-secondary">{words.channels.until(format.time(offer.expires_at))}</p>
        </div>
      )}
    </div>
  );
}

function Webhooks() {
  const words = useSettingsWords();
  const found = useRead<{ items: readonly Webhook[] }>("/webhooks");
  const [told, setTold] = useState("");
  return (
    <div className="space-y-3">
      <p role="status" className="empty:hidden">
        {told}
      </p>
      <Loaded found={found}>
        {(view) =>
          view.items.length === 0 ? (
            <Empty sign="dot" title={words.channels.webhooksNone} />
          ) : (
            <ul className="space-y-3">
              {view.items.map((hook) => (
                <WebhookRow key={hook.name} hook={hook} tell={setTold} />
              ))}
            </ul>
          )
        }
      </Loaded>
    </div>
  );
}

function WebhookRow({ hook, tell }: { hook: Webhook; tell: (text: string) => void }) {
  const words = useSettingsWords();
  const take = useChange<object, unknown>({
    method: "DELETE",
    path: "/webhooks",
    touches: ["/webhooks"],
    onDone: () => tell(words.channels.webhookTaken(exposed(hook.name))),
  });
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold">{exposedName(hook.name)}</p>
      <Facts>
        <Fact name={words.channels.address}>
          <code className="break-all">{`/hooks/${exposed(hook.name)}`}</code>
        </Fact>
        <Fact name={words.channels.event}>{exposed(hook.event)}</Fact>
        <Fact name={words.channels.secret}>
          {hook.has_secret ? words.channels.secretSet : words.channels.secretNotSet}
        </Fact>
      </Facts>
      <p className="text-secondary">{words.channels.waiting(hook.waiting)}</p>
      <ConsequenceButton
        change={take}
        body={{ name: hook.name }}
        title={words.channels.webhookTitle(exposed(hook.name))}
        about={words.channels.webhookAbout}
        yes={words.channels.webhookYes}
      >
        {words.channels.webhookTake}
      </ConsequenceButton>
    </li>
  );
}

/** The forms that the server accepts (`packages/cli/src/gateway/senders.ts`). It checks them again: here they are said beside the field. */
const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const EVENT = /^[a-z][a-z0-9_]{0,63}$/;
const SECRET = /^whsec_[A-Za-z0-9+/]{32,88}={0,2}(?: whsec_[A-Za-z0-9+/]{32,88}={0,2}){0,3}$/;

/** Adds a webhook. A name, an event or a secret in a wrong form is said beside its field, and nothing is sent. */
function AddWebhook() {
  const words = useSettingsWords();
  const [name, setName] = useState("");
  const [event, setEvent] = useState("");
  const [secret, setSecret] = useState("");
  const [replaces, setReplaces] = useState(false);
  const [added, setAdded] = useState<Added | null>(null);
  const [isTried, setTried] = useState(false);
  const add = useChange<{ name: string; event: string; replaces: boolean; secret?: string }, Added>(
    {
      method: "POST",
      path: "/webhooks",
      touches: ["/webhooks"],
      onDone: (answer) => {
        // The secret is shown once, from this answer only; the list keeps whether one is set.
        setAdded(answer);
        setName("");
        setEvent("");
        setSecret("");
        setReplaces(false);
        setTried(false);
      },
    },
  );
  const refused = add.state.at === "refused" ? add.state.error : null;
  const isTaken = refused instanceof ApiFailed && refused.code === "ERR_EXISTS";
  const given = { name: name.trim(), event: event.trim(), secret: secret.trim() };
  const wrong = {
    name: NAME.test(given.name) ? null : words.channels.nameHint,
    event: EVENT.test(given.event) ? null : words.channels.eventHint,
    secret: given.secret === "" || SECRET.test(given.secret) ? null : words.channels.secretForm,
  };
  return (
    <div className="space-y-3">
      <TextField
        label={words.channels.name}
        hint={words.channels.nameHint}
        value={name}
        onChange={setName}
        isCode
        most={64}
        problem={
          isTried && wrong.name !== null ? wrong.name : isTaken ? words.channels.nameTaken : null
        }
      />
      <TextField
        label={words.channels.event}
        hint={words.channels.eventHint}
        value={event}
        onChange={setEvent}
        isCode
        most={64}
        problem={isTried ? wrong.event : null}
      />
      <TextField
        label={words.channels.secretLabel}
        hint={words.channels.secretHint}
        value={secret}
        onChange={setSecret}
        isSecret
        isCode
        most={1024}
        problem={isTried ? wrong.secret : null}
      />
      <Switch
        label={words.channels.replace}
        about={words.channels.replaceAbout}
        isOn={replaces}
        onChange={setReplaces}
      />
      <Button
        look="main"
        isBusy={add.state.at === "sending"}
        onClick={() => {
          setAdded(null);
          setTried(true);
          if (wrong.name !== null || wrong.event !== null || wrong.secret !== null) return;
          void add.send({
            name: given.name,
            event: given.event,
            replaces,
            ...(given.secret === "" ? {} : { secret: given.secret }),
          });
        }}
      >
        {words.channels.addButton}
      </Button>
      {!isTaken && (
        <Outcome
          state={add.state}
          // With a secret of the person nothing is shown below, so nothing is promised.
          done={added?.value == null ? words.channels.addedOwn : words.channels.added}
        />
      )}
      {added !== null && added.value !== null && (
        <div className="space-y-2 rounded-md border border-subtle p-3">
          <p className="font-semibold">{words.channels.shownOnce}</p>
          <code className="block break-all font-mono">{added.value}</code>
        </div>
      )}
    </div>
  );
}
