/**
 * Channels and webhooks (plan §14, §13, §16.3): the ways in which messages reach this computer. WhatsApp is not built in this version, so it
 * says that it is not connected, and why. A phone is paired only when the person asks for its words, and it is listed once a phone has typed
 * them. A webhook is added with its name and event, and its secret is shown once. The page starts nothing.
 */

import type { Capabilities } from "@harness/bff/wire";
import { useState } from "react";
import { useChange } from "../../api/change.ts";
import { change, isSignedOut } from "../../api/client.ts";
import { useRead, useReadAgain } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { Switch, TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Fact, Facts, Notice, Wrong } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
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
                  {reason !== null && <p>{exposed(reason)}</p>}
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
  return (
    <div className="space-y-3">
      <Loaded found={found}>
        {(view) =>
          view.devices.length === 0 ? (
            <Empty sign="dot" title={words.channels.phonesNone} />
          ) : (
            <ul className="space-y-3">
              {view.devices.map((phone) => (
                <PhoneRow key={phone.device_id} phone={phone} />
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

function PhoneRow({ phone }: { phone: Phone }) {
  const words = useSettingsWords();
  const format = useFormat();
  const take = useChange<object, unknown>({
    method: "DELETE",
    path: `/devices/${encodeURIComponent(phone.device_id)}`,
    touches: ["/devices"],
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

/** Why a row of the table answers unavailable here, from the capability list of the server; null when it is offered. */
function reasonOf(view: Capabilities, method: string, path: string): string | null {
  return (
    view.unavailable.find((line) => line.method === method && line.path === path)?.reason ?? null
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
  if (reason !== null)
    return (
      <Notice tone="warn" sign="skip" title={words.channels.pairNoHome}>
        {exposed(reason)}
      </Notice>
    );
  return (
    <div className="space-y-3">
      <Switch
        label={words.channels.acting}
        about={words.channels.actingAbout}
        isOn={acting}
        onChange={setActing}
      />
      <Button
        look="main"
        isBusy={isAsking}
        onClick={() => {
          setAsking(true);
          setRefusal(null);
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
  return (
    <Loaded found={found}>
      {(view) =>
        view.items.length === 0 ? (
          <Empty sign="dot" title={words.channels.webhooksNone} />
        ) : (
          <ul className="space-y-3">
            {view.items.map((hook) => (
              <WebhookRow key={hook.name} hook={hook} />
            ))}
          </ul>
        )
      }
    </Loaded>
  );
}

function WebhookRow({ hook }: { hook: Webhook }) {
  const words = useSettingsWords();
  const take = useChange<object, unknown>({
    method: "DELETE",
    path: "/webhooks",
    touches: ["/webhooks"],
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
        yes={words.channels.takeYes}
      >
        {words.channels.takeAway}
      </ConsequenceButton>
    </li>
  );
}

/** Which field a refusal of the server is about: its sentence names the field. */
function fieldOf(message: string): "name" | "event" | "secret" | null {
  if (message.startsWith("NAME ") || message.includes("is called")) return "name";
  if (message.startsWith("--event")) return "event";
  if (message.startsWith("the secret of a sender")) return "secret";
  return null;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : "");

/** Adds a webhook. The server refuses a wrong name, event or secret with its sentence, which stands beside that field. */
function AddWebhook() {
  const words = useSettingsWords();
  const shared = useWords();
  const [name, setName] = useState("");
  const [event, setEvent] = useState("");
  const [secret, setSecret] = useState("");
  const [replaces, setReplaces] = useState(false);
  const [added, setAdded] = useState<Added | null>(null);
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
      },
    },
  );
  const refused = add.state.at === "refused" ? add.state.error : null;
  const message = refused === null ? "" : messageOf(refused);
  const field = refused === null ? null : fieldOf(message);
  return (
    <div className="space-y-3">
      <TextField
        label={words.channels.name}
        hint={words.channels.nameHint}
        value={name}
        onChange={setName}
        isCode
        most={64}
        problem={field === "name" ? message : null}
      />
      <TextField
        label={words.channels.event}
        hint={words.channels.eventHint}
        value={event}
        onChange={setEvent}
        isCode
        most={64}
        problem={field === "event" ? message : null}
      />
      <TextField
        label={words.channels.secretLabel}
        hint={words.channels.secretHint}
        value={secret}
        onChange={setSecret}
        isSecret
        isCode
        most={1024}
        problem={field === "secret" ? message : null}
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
          void add.send({
            name: name.trim(),
            event: event.trim(),
            replaces,
            ...(secret.trim() === "" ? {} : { secret: secret.trim() }),
          });
        }}
      >
        {words.channels.addButton}
      </Button>
      {(refused === null || field === null) && (
        <Outcome state={add.state} done={words.channels.added} />
      )}
      {refused !== null && field === null && !isSignedOut(refused) && (
        <Wrong error={refused} title={shared.sent.refused} />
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
