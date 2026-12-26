/**
 * Before and after a change (plan §11.4 "Evolution lab"): how many tries were solved with each version, with the range in which the true share
 * likely lies. The drawing and the table say the same, so nobody needs the drawing.
 */
import { useFormat } from "../../ui/format.ts";
import { Table } from "../../ui/table.tsx";
import { exposed } from "../../ui/text.ts";
import { type Comparison, likely, type Tries } from "./comparisons.ts";
import { useLearnWords } from "./words.ts";

const ROW = 28;
const MIDDLE = ROW / 2;
/** The words, the scale and the share of one version. On a narrow window the words stand above, and every scale has the same length. */
const LINE =
  "grid grid-cols-[minmax(0,1fr)_3rem] items-center gap-x-4 sm:col-span-3 sm:grid-cols-subgrid";

export function BeforeAfter({ comparison }: { comparison: Comparison }) {
  const words = useLearnWords().compare;
  const format = useFormat();
  const { name, isRecording, before, after } = comparison;
  const rows = [
    { key: "before", said: words.before, tries: before, color: "text-secondary" },
    { key: "after", said: words.after, tries: after, color: "text-amber" },
  ] as const;
  const title = isRecording ? words.recording(exposed(name)) : exposed(name);
  return (
    <figure className="space-y-3">
      <figcaption className="font-medium">{title}</figcaption>
      {isRecording && <p className="text-secondary">{words.recordingMeans}</p>}
      <div
        aria-hidden="true"
        className="space-y-1 sm:grid sm:grid-cols-[max-content_minmax(0,1fr)_3rem] sm:gap-x-4"
      >
        {rows.map(({ key, said, tries, color }) => (
          <div key={key} className={LINE}>
            <span className="col-span-2 text-sm sm:col-span-1">{said}</span>
            <Range tries={tries} color={color} />
            <span className="text-end text-sm tabular-nums">
              {tries.of === 0 ? words.none : format.percent(tries.solved / tries.of)}
            </span>
          </div>
        ))}
        <div className={LINE}>
          <span className="flex justify-between text-xs text-muted sm:col-start-2">
            <span>{format.percent(0)}</span>
            <span>{format.percent(1)}</span>
          </span>
        </div>
      </div>
      <Table
        caption={words.caption(title)}
        columns={[
          {
            name: words.version,
            show: ({ said }) => <span className="whitespace-nowrap">{said}</span>,
          },
          { name: words.solved, isNumber: true, show: ({ tries }) => format.number(tries.solved) },
          { name: words.tried, isNumber: true, show: ({ tries }) => format.number(tries.of) },
          {
            name: words.share,
            isNumber: true,
            show: ({ tries }) =>
              tries.of === 0 ? words.none : format.percent(tries.solved / tries.of),
          },
          {
            name: words.likely,
            isNumber: true,
            show: ({ tries }) => {
              const range = likely(tries);
              return range === null
                ? words.none
                : words.between(format.percent(range[0]), format.percent(range[1]));
            },
          },
        ]}
        rows={rows}
        keyOf={({ key }) => key}
      />
    </figure>
  );
}

/** A dot for what was seen, and a line for where the true share likely is. */
function Range({ tries, color }: { tries: Tries; color: string }) {
  const range = likely(tries);
  const at = (share: number) => `${share * 100}%`;
  return (
    <svg height={ROW} className={`block w-full overflow-visible ${color}`} role="presentation">
      <line x1="0%" x2="100%" y1={MIDDLE} y2={MIDDLE} className="stroke-subtle" strokeWidth={1} />
      {range !== null && (
        <>
          <line
            x1={at(range[0])}
            x2={at(range[1])}
            y1={MIDDLE}
            y2={MIDDLE}
            stroke="currentColor"
            strokeWidth={4}
            strokeLinecap="round"
            opacity={0.45}
          />
          <circle
            cx={at(tries.solved / tries.of)}
            cy={MIDDLE}
            r={6}
            fill="currentColor"
            className="stroke-canvas"
            strokeWidth={2}
          />
        </>
      )}
    </svg>
  );
}
