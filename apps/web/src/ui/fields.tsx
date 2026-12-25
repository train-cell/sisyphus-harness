/** Fields to fill in. Each has its name above it, a hint below it, and its mistake where the person is looking. */
import { type ReactNode, useId } from "react";

interface FieldProps {
  readonly label: string;
  readonly hint?: ReactNode;
  readonly problem?: string | null;
}

const FRAME = "block w-full rounded-md border border-control bg-surface px-3";

function Field({
  label,
  hint,
  problem,
  children,
}: FieldProps & {
  children: (names: { id: string; described: string; isWrong: boolean }) => ReactNode;
}) {
  const id = useId();
  const isWrong = problem != null && problem !== "";
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block font-medium">
        {label}
      </label>
      {children({ id, described: `${id}-hint ${id}-problem`, isWrong })}
      <p id={`${id}-hint`} className="text-sm text-muted empty:hidden">
        {hint}
      </p>
      <p id={`${id}-problem`} role="alert" className="text-fail empty:hidden">
        {problem}
      </p>
    </div>
  );
}

export function TextField({
  value,
  onChange,
  isCode = false,
  isSecret = false,
  most = 200,
  ...field
}: FieldProps & {
  value: string;
  onChange: (value: string) => void;
  /** A name or an address, where each sign counts. */
  isCode?: boolean;
  isSecret?: boolean;
  most?: number;
}) {
  return (
    <Field {...field}>
      {({ id, described, isWrong }) => (
        <input
          id={id}
          type={isSecret ? "password" : "text"}
          value={value}
          maxLength={most}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={isSecret ? "new-password" : "off"}
          spellCheck={!isCode && !isSecret}
          aria-invalid={isWrong}
          aria-describedby={described}
          className={`${FRAME} min-h-11 ${isCode ? "font-mono" : ""}`}
        />
      )}
    </Field>
  );
}

export function TextArea({
  value,
  onChange,
  rows = 6,
  isCode = false,
  ...field
}: FieldProps & {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  isCode?: boolean;
}) {
  return (
    <Field {...field}>
      {({ id, described, isWrong }) => (
        <textarea
          id={id}
          rows={rows}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={!isCode}
          aria-invalid={isWrong}
          aria-describedby={described}
          className={`${FRAME} py-3 ${isCode ? "font-mono text-sm" : ""}`}
        />
      )}
    </Field>
  );
}

export function Choice<Value extends string>({
  value,
  options,
  onChange,
  ...field
}: FieldProps & {
  value: Value;
  options: readonly (readonly [value: Value, name: string])[];
  onChange: (value: Value) => void;
}) {
  return (
    <Field {...field}>
      {({ id, described, isWrong }) => (
        <select
          id={id}
          value={value}
          onChange={(event) => {
            const found = options.find(([one]) => one === event.target.value);
            if (found !== undefined) onChange(found[0]);
          }}
          aria-invalid={isWrong}
          aria-describedby={described}
          className={`${FRAME} min-h-11`}
        >
          {options.map(([one, name]) => (
            <option key={one} value={one}>
              {name}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/**
 * On or off. It shows what the server has said. While a press is on its way it stays as it was, and the words beside it say that it is
 * being changed.
 */
export function Switch({
  label,
  about,
  isOn,
  isBusy = false,
  onChange,
}: {
  label: string;
  about?: ReactNode;
  isOn: boolean;
  isBusy?: boolean;
  onChange: (isOn: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <button
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-disabled={isBusy}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-about`}
        onClick={() => {
          if (!isBusy) onChange(!isOn);
        }}
        className={`mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 ${isOn ? "justify-end border-amber bg-amber" : "justify-start border-control bg-surface"} ${isBusy ? "opacity-70" : ""}`}
      >
        <span className={`size-4 rounded-full ${isOn ? "bg-on-amber" : "bg-control"}`} />
      </button>
      <div className="min-w-0">
        <p id={`${id}-label`} className="font-medium">
          {label}
        </p>
        <div id={`${id}-about`} className="text-sm text-secondary empty:hidden">
          {about}
        </div>
      </div>
    </div>
  );
}
