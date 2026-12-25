/**
 * The first guide (plan H13, M7.7): three steps, each one skippable. The server is asked only after a press, and the guide changes nothing.
 */
import type { SiteDoctor } from "@harness/bff";
import { type ReactNode, useState } from "react";
import { get } from "../../api/client.ts";
import { linkTo } from "../../ui/address.ts";
import { Icon } from "../../ui/icons.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Wrong } from "../../ui/parts.tsx";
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

/** The names of the models of the answer, or null when the answer has not the shape that it should have. */
function modelNames(value: unknown): readonly string[] | null {
  if (typeof value !== "object" || value === null || !("items" in value)) return null;
  const { items } = value;
  if (!Array.isArray(items)) return null;
  return items.flatMap((item: unknown) =>
    typeof item === "object" && item !== null && "name" in item && typeof item.name === "string"
      ? [item.name]
      : [],
  );
}

function ModelsStep() {
  const words = useFirstWords();
  const { state, ask } = useAsk<unknown>("/providers/models");
  return (
    <Step number={2} title={words.models.title} about={words.models.about}>
      {() => {
        const names = state.kind === "answered" ? modelNames(state.value) : null;
        return (
          <div className="space-y-3">
            <Button look="main" isBusy={state.kind === "busy"} onClick={() => void ask()}>
              {words.models.check}
            </Button>
            {state.kind === "failed" && <Wrong error={state.error} onAgain={() => void ask()} />}
            {state.kind === "answered" && (
              <p role="status" className="font-medium">
                {names === null
                  ? words.problem
                  : names.length === 0
                    ? words.models.none
                    : names.length === 1
                      ? `${words.models.one} ${names[0]}`
                      : words.models.some(names.length)}
              </p>
            )}
          </div>
        );
      }}
    </Step>
  );
}

function PairingStep() {
  const words = useFirstWords();
  return (
    <Step number={3} title={words.pairing.title} about={words.pairing.about}>
      {() => null}
    </Step>
  );
}
