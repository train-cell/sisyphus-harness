/** How something that was read is shown: while it comes, when it does not come, when it is old, when it is empty, when it has gaps. */
import type { ReactNode } from "react";
import { ApiFailed, isSignedOut } from "../api/client.ts";
import { useWords } from "../words/index.ts";
import type { Sign } from "./icons.tsx";
import { Icon } from "./icons.tsx";
import { Button, Notice, Wrong } from "./parts.tsx";
import { plain } from "./text.ts";

export interface Found<T> {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly refetch: () => Promise<unknown>;
}

/** Shows what was read. An answer that could not be renewed stays, and the page says that it may be old. */
export function Loaded<T>({
  found: { data, error, refetch },
  children,
}: {
  found: Found<T>;
  children: (data: T) => ReactNode;
}) {
  const words = useWords();
  const failed = error !== null && !isSignedOut(error);
  if (data === undefined) {
    if (!failed)
      return (
        <p role="status" className="text-secondary">
          {words.loading}
        </p>
      );
    return isMissing(error) ? (
      <Missing error={error} />
    ) : (
      <Wrong error={error} onAgain={() => void refetch()} />
    );
  }
  return (
    <>
      {failed && (
        <Notice role="status" tone="warn" sign="clock" title={words.old.title} className="mb-4">
          <Button isSmall sign="again" onClick={() => void refetch()}>
            {words.again}
          </Button>
        </Notice>
      )}
      {children(data)}
    </>
  );
}

const isMissing = (error: unknown): error is ApiFailed =>
  error instanceof ApiFailed && error.status === 501;

/** A part of the harness that this server does not have. It is no mistake, and trying again does not help. */
export function Missing({ error }: { error: ApiFailed }) {
  const words = useWords();
  return (
    <Notice tone="quiet" sign="skip" title={words.missing}>
      <p>{plain(error.message)}</p>
    </Notice>
  );
}

/** Nothing is there, and that is right. It says what would be here and how it comes about. */
export function Empty({
  sign = "dot",
  title,
  children,
}: {
  sign?: Sign;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex gap-3 rounded-md border border-dashed border-strong p-5">
      <Icon sign={sign} className="mt-1 text-muted" />
      <div className="min-w-0 space-y-2">
        <p className="font-medium">{title}</p>
        {children !== undefined && <div className="space-y-3 text-secondary">{children}</div>}
      </div>
    </div>
  );
}

/** Some of it is missing. What is there is right, and the page names what is not. */
export function Partial({ children }: { children: ReactNode }) {
  const words = useWords();
  return (
    <Notice role="status" tone="warn" sign="warn" title={words.partial}>
      {children}
    </Notice>
  );
}

/** Stars stand where a stored secret was. What is shown is not the whole text. */
export function Redacted() {
  const words = useWords();
  return <Notice tone="warn" sign="warn" title={words.redacted} />;
}
