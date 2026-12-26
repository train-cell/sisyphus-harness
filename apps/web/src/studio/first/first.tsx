/**
 * The first guide (plan H13, M7.7): three steps, each one skippable. The server is asked only after a press, and the guide changes nothing
 * but the mark that it was seen.
 */
import type { SiteAnswering, SiteDoctor, SiteFirstGuide } from "@harness/bff";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useChange } from "../../api/change.ts";
import { get } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import { linkTo } from "../../ui/address.ts";
import { Icon } from "../../ui/icons.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, CommandLine, Wrong } from "../../ui/parts.tsx";
import { oneLine } from "../../ui/text.ts";
import { GUIDE } from "./card.tsx";
import { useFirstWords } from "./words.ts";

/** One thing the doctor looked at. */
type SiteFinding = SiteDoctor["checks"][number];

type Asked<T> =
  | { readonly kind: "idle" }
  | { readonly kind: "busy" }
  | { readonly kind: "answered"; readonly value: T }
  | { readonly kind: "failed"; readonly error: unknown };

/** One question to the server, asked by a press and never by opening the page. */
function useAsk<T>(path: string) {
  const [state, setState] = useState<Asked<T>>({ kind: "idle" });
  const ask = async () => {
    setState({ kind: "busy" });
    try {
      setState({ kind: "answered", value: await get<T>(path) });
    } catch (error) {
      setState({ kind: "failed", error });
    }
  };
  return { state, ask };
}

export default function FirstSteps() {
  const words = useFirstWords();
  useSeen();
  return (
    <Page title={words.title} about={words.about}>
      <div className="space-y-8">
        <DoctorStep />
        <ModelsStep />
        <PairingStep />
      </div>
      <a
        {...linkTo("/")}
        className="mt-8 inline-flex min-h-11 items-center rounded-md bg-amber px-4 py-2 font-semibold text-on-amber hover:bg-amber-hover"
      >
        {words.done}
      </a>
    </Page>
  );
}

/** Whoever has opened the guide has seen it, whatever they do in it. A mark that cannot be kept only means that it is offered again. */
function useSeen(): void {
  const { data } = useRead<SiteFirstGuide>(GUIDE);
  const { send } = useChange({ method: "POST", path: GUIDE, touches: [GUIDE] });
  const isSent = useRef(false);
  useEffect(() => {
    if (data?.is_seen !== false || isSent.current) return;
    isSent.current = true;
    void send({});
  }, [data, send]);
}

/** A step: its place in the three, its words, and a way to skip it. A skipped step says so and keeps no answer. */
function Step({
  number,
  title,
  about,
  children,
}: {
  readonly number: number;
  readonly title: string;
  readonly about: string;
  readonly children: (skip: () => void) => ReactNode;
}) {
  const words = useFirstWords();
  const [isSkipped, setSkipped] = useState(false);
  return (
    <section aria-labelledby={`step-${number}`} className="space-y-3">
      <p className="text-sm text-muted">{words.step(number, 3)}</p>
      <Part title={title} about={about}>
        {isSkipped ? (
          <p className="text-secondary">{words.skipped}</p>
        ) : (
          <>
            {children(() => setSkipped(true))}
            <Button isSmall look="quiet" onClick={() => setSkipped(true)}>
              {words.skip}
            </Button>
          </>
        )}
      </Part>
    </section>
  );
}

function DoctorStep() {
  const words = useFirstWords();
  const { state, ask } = useAsk<SiteDoctor>("/doctor");
  return (
    <Step number={1} title={words.doctor.title} about={words.doctor.about}>
      {() => (
        <div className="space-y-3">
          <Button look="main" isBusy={state.kind === "busy"} onClick={() => void ask()}>
            {words.doctor.check}
          </Button>
          {state.kind === "failed" && <Wrong error={state.error} onAgain={() => void ask()} />}
          {state.kind === "answered" && (
            <>
              <p role="status" className="font-medium">
                {state.value.is_ready ? words.doctor.ready : words.doctor.notReady}
              </p>
              <ul className="space-y-2">
                {state.value.checks.map((finding) => (
                  <FindingLine key={finding.id} finding={finding} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Step>
  );
}

function FindingLine({ finding }: { readonly finding: SiteFinding }) {
  const words = useFirstWords();
  const sign = finding.state === "ok" ? "check" : finding.state === "limited" ? "warn" : "cross";
  return (
    <li className="flex items-start gap-2">
      <Icon sign={sign} className="mt-1 shrink-0" />
      <span>
        <span className="font-medium">{finding.name}</span>{" "}
        <span className="text-muted">({words.doctor.states[finding.state] ?? finding.state})</span>
        <span className="block text-secondary">{finding.says}</span>
        {finding.next !== undefined && <span className="block text-secondary">{finding.next}</span>}
      </span>
    </li>
  );
}

function ModelsStep() {
  const words = useFirstWords();
  const { state, ask } = useAsk<SiteAnswering>("/providers/answering");
  return (
    <Step number={2} title={words.models.title} about={words.models.about}>
      {() => (
        <div className="space-y-3">
          <Button look="main" isBusy={state.kind === "busy"} onClick={() => void ask()}>
            {words.models.check}
          </Button>
          {state.kind === "failed" && <Wrong error={state.error} onAgain={() => void ask()} />}
          {state.kind === "answered" && <Answering found={state.value} />}
        </div>
      )}
    </Step>
  );
}

/** The names come from other programs, so they are shown as plain text and cut. */
function Answering({ found: { ports, servers } }: { readonly found: SiteAnswering }) {
  const words = useFirstWords();
  const { command } = useSigned();
  if (servers.length === 0)
    return (
      <p role="status" className="font-medium">
        {words.models.none(ports.join(", "))}
      </p>
    );
  return (
    <div className="space-y-3">
      <p role="status" className="font-medium">
        {words.models.some(servers.length)}
      </p>
      <ul className="space-y-2">
        {servers.map(({ port, needs_key, models }) => (
          <li key={port} className="flex items-start gap-2">
            <Icon sign={needs_key ? "warn" : "check"} className="mt-1 shrink-0" />
            <span className="min-w-0 break-words">
              <span className="font-medium">{words.models.port(port)}</span>{" "}
              <span className="text-secondary">
                {needs_key
                  ? words.models.needsKey
                  : models.length === 0
                    ? words.models.noModel
                    : models
                        .slice(0, MOST_NAMES)
                        .map((name) => oneLine(name, 80))
                        .join(", ")}
                {models.length > MOST_NAMES && ` ${words.models.more(models.length - MOST_NAMES)}`}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-secondary">{words.models.next}</p>
      <CommandLine>{`${command} models find`}</CommandLine>
    </div>
  );
}

const MOST_NAMES = 8;

function PairingStep() {
  const words = useFirstWords();
  return (
    <Step number={3} title={words.pairing.title} about={words.pairing.about}>
      {() => null}
    </Step>
  );
}
