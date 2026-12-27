/** A collector of traces on this computer, and the form of what it takes. */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";

export interface Taken {
  readonly line: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export interface Collector {
  readonly host: string;
  readonly url: string;
  /** Every connection counts, also one that says nothing. */
  readonly connections: () => number;
  readonly taken: Taken[];
  /** What it does with the next requests. */
  answers: (answer: ServerResponse) => void;
  /** From now on nobody listens. The request that it has already is still answered. */
  leaves(): void;
  close(): Promise<void>;
}

/** The answer of a collector that has taken everything (OTLP/HTTP, "Full Success"). */
export const TAKEN = (answer: ServerResponse): void => {
  answer.writeHead(200, { "content-type": "application/json" }).end("{}");
};

/** stands in: the collector of the owner, a program of somebody else on another port or another computer. It speaks HTTP and OTLP/JSON. */
export async function openCollector(): Promise<Collector> {
  const taken: Taken[] = [];
  const open = new Set<Socket>();
  let connections = 0;
  const server = createServer((asked, answer) => {
    const pieces: Buffer[] = [];
    asked.on("data", (piece: Buffer) => pieces.push(piece));
    asked.on("end", () => {
      const body = Buffer.concat(pieces).toString("utf8");
      taken.push({ line: `${asked.method} ${asked.url}`, headers: asked.headers, body });
      collector.answers(answer);
    });
  });
  server.on("connection", (socket: Socket) => {
    connections += 1;
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const collector: Collector = {
    host: `127.0.0.1:${port}`,
    url: `http://127.0.0.1:${port}/v1/traces`,
    connections: () => connections,
    taken,
    answers: TAKEN,
    leaves: () => void server.close(),
    close: () =>
      new Promise((done) => {
        for (const socket of open) socket.destroy();
        server.close(() => done());
      }),
  };
  return collector;
}

type Form = "text" | "hex16" | "hex8" | "ns" | "uint32" | "bool" | "double" | "int64" | "value";
type Member = Form | readonly [message: string] | readonly [message: string, "list"];

/**
 * The messages of the published proto that a request for traces is made of, with the names that they have in JSON (opentelemetry-proto,
 * `collector/trace/v1`, `trace/v1`, `resource/v1`, `common/v1`, read on 2026-12-26). In JSON a 64-bit number is a text, an enum is its
 * number, and the IDs are hex (OTLP specification, "JSON Protobuf Encoding").
 */
const PROTO: Readonly<Record<string, Readonly<Record<string, Member>>>> = {
  ExportTraceServiceRequest: { resourceSpans: ["ResourceSpans", "list"] },
  ResourceSpans: {
    resource: ["Resource"],
    scopeSpans: ["ScopeSpans", "list"],
    schemaUrl: "text",
  },
  Resource: { attributes: ["KeyValue", "list"], droppedAttributesCount: "uint32" },
  ScopeSpans: { scope: ["InstrumentationScope"], spans: ["Span", "list"], schemaUrl: "text" },
  InstrumentationScope: {
    ...{ name: "text", version: "text", attributes: ["KeyValue", "list"] },
    droppedAttributesCount: "uint32",
  },
  Span: {
    ...{ traceId: "hex16", spanId: "hex8", traceState: "text", parentSpanId: "hex8" },
    ...{ flags: "uint32", name: "text", kind: "uint32" },
    ...{ startTimeUnixNano: "ns", endTimeUnixNano: "ns" },
    ...{ attributes: ["KeyValue", "list"], droppedAttributesCount: "uint32" },
    ...{ events: ["Event", "list"], droppedEventsCount: "uint32" },
    ...{ links: ["Link", "list"], droppedLinksCount: "uint32", status: ["Status"] },
  },
  Status: { message: "text", code: "uint32" },
  KeyValue: { key: "text", value: ["AnyValue"] },
  AnyValue: { stringValue: "text", boolValue: "bool", intValue: "int64", doubleValue: "double" },
};

const FORMS: Readonly<Record<Exclude<Form, "value">, (value: unknown) => boolean>> = {
  text: (value) => typeof value === "string",
  hex16: (value) => typeof value === "string" && /^[0-9a-f]{32}$/.test(value) && /[^0]/.test(value),
  hex8: (value) => typeof value === "string" && /^[0-9a-f]{16}$/.test(value) && /[^0]/.test(value),
  ns: (value) => typeof value === "string" && /^[1-9][0-9]{18}$/.test(value),
  uint32: (value) => Number.isInteger(value) && Number(value) >= 0 && Number(value) < 2 ** 32,
  bool: (value) => typeof value === "boolean",
  double: (value) => typeof value === "number",
  int64: (value) => typeof value === "string" && /^-?[0-9]{1,19}$/.test(value),
};

/** Everything in this value that the published proto does not have in its JSON form, as paths. */
export function notOfProto(
  value: unknown,
  message = "ExportTraceServiceRequest",
  path = "",
): string[] {
  const known = PROTO[message];
  if (known === undefined || typeof value !== "object" || value === null || Array.isArray(value))
    return [`${path} is no ${message}`];
  const members = Object.entries(value);
  const own = message === "AnyValue" && members.length !== 1 ? [`${path} has no one value`] : [];
  return own.concat(
    members.flatMap(([name, member]) => {
      const at = `${path}/${name}`;
      const form = Object.hasOwn(known, name) ? known[name] : undefined;
      if (form === undefined) return [`${at} is not in ${message}`];
      if (typeof form === "string")
        return form !== "value" && FORMS[form](member) ? [] : [`${at} is no ${form}`];
      const [inner, isList] = form;
      if (isList === undefined) return notOfProto(member, inner, at);
      if (!Array.isArray(member)) return [`${at} is no list`];
      return member.flatMap((one, index) => notOfProto(one, inner, `${at}/${index}`));
    }),
  );
}
