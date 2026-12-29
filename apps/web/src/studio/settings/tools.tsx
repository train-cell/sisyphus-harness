/**
 * Tool servers (plan §14, H9, J2): the programs and addresses that can give the harness tools. A server is written into the person's own
 * file, for every project, and starts nothing: a run asks before it starts one. A server kept by a project is read in place and is not
 * changed here.
 */
import type { SiteToolServer, SiteToolServers } from "@harness/bff/wire";
import { useId, useState } from "react";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { Choice, Switch, TextField } from "../../ui/fields.tsx";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Fact, Facts, Notice } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Settings =
  | { readonly kind: "stdio"; readonly command: string; readonly args: readonly string[] }
  | { readonly kind: "http"; readonly url: string };

export default function ToolServersPage(_: PageProps) {
  const words = useSettingsWords();
  const found = useRead<SiteToolServers>("/mcp");
  // What was removed is said here, because the row of the server goes away with the removal.
  const [told, setTold] = useState("");
  return (
    <Page title={words.tools.title} about={words.tools.about}>
      <p role="status" className="empty:hidden">
        {told}
      </p>
      <Loaded found={found}>
        {(view) => (
          <div className="space-y-6">
            <Part title={words.tools.servers}>
              {view.servers.length === 0 ? (
                <Empty sign="dot" title={words.tools.none}>
                  <p>{words.tools.noneAbout}</p>
                </Empty>
              ) : (
                <ul className="space-y-3">
                  {view.servers.map((server) => (
                    <ServerOf
                      key={`${server.from}/${server.name}`}
                      server={server}
                      tell={setTold}
                    />
                  ))}
                </ul>
              )}
            </Part>
            <Part title={words.tools.add} about={words.tools.addAbout}>
              <AddServer />
            </Part>
            {view.notes.length > 0 && (
              <Part title={words.tools.notes}>
                <ul className="space-y-2">
                  {view.notes.map((note) => (
                    <li key={note.path} className="rounded-md border border-subtle p-3">
                      <p className="font-semibold">{exposed(note.path)}</p>
                      <p lang="en">{exposed(note.text)}</p>
                    </li>
                  ))}
                </ul>
              </Part>
            )}
          </div>
        )}
      </Loaded>
    </Page>
  );
}

function ServerOf({ server, tell }: { server: SiteToolServer; tell: (text: string) => void }) {
  const words = useSettingsWords();
  const own = server.from === "own";
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold">{exposedName(server.name)}</p>
      <Facts>
        <Fact name={words.tools.kind}>
          {server.kind === "stdio" ? words.tools.program : words.tools.address}
        </Fact>
        <Fact name={words.tools.runs}>
          <code className="break-all">{exposed(server.runs)}</code>
        </Fact>
        <Fact name={words.tools.from}>{own ? words.tools.own : words.tools.project}</Fact>
        <Fact name={words.tools.variables}>
          {server.variables.length === 0
            ? words.common.none
            : server.variables.map(exposedName).join(", ")}
        </Fact>
      </Facts>
      {server.without.length > 0 && (
        <Notice tone="warn" sign="skip" title={words.tools.without}>
          {server.without.map(exposedName).join(", ")}
        </Notice>
      )}
      {!own && <p className="text-secondary">{words.tools.projectNote}</p>}
      {server.is_hidden && <Notice tone="warn" sign="skip" title={words.tools.hidden} />}
      {own && <RemoveServer name={server.name} tell={tell} />}
    </li>
  );
}

/** Takes one of the person's own servers out. Only the own file changes: the files of a project keep theirs. */
function RemoveServer({ name, tell }: { name: string; tell: (text: string) => void }) {
  const words = useSettingsWords();
  const drop = useChange<{ name: string }, unknown>({
    method: "DELETE",
    path: "/mcp",
    touches: ["/mcp"],
    onDone: () => tell(words.tools.removed(exposedName(name))),
  });
  return (
    <ConsequenceButton
      change={drop}
      body={{ name }}
      title={words.tools.remove(exposedName(name))}
      about={words.tools.removeAbout}
      yes={words.tools.removeYes}
    >
      {words.tools.remove(exposedName(name))}
    </ConsequenceButton>
  );
}

/** Each line is one argument, exactly as it stands: spaces can belong to it, and so can an empty line between two others. */
const argumentsIn = (text: string): string[] => {
  const lines = text.replace(/(?:\r?\n)+$/, "");
  return lines === "" ? [] : lines.split(/\r?\n/);
};

/** As `packages/mcp` takes them. */
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,30}[A-Za-z0-9])?$/;

/** Adds a server to the person's own file. The server asks nothing and starts nothing; a run asks before it starts one. */
function AddServer() {
  const words = useSettingsWords();
  const id = useId();
  const [kind, setKind] = useState<"stdio" | "http">("stdio");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [url, setUrl] = useState("");
  const [replaces, setReplaces] = useState(false);
  const [isTried, setTried] = useState(false);
  const add = useChange<{ name: string; settings: Settings; replaces: boolean }, unknown>({
    method: "POST",
    path: "/mcp",
    touches: ["/mcp"],
    onDone: () => {
      setName("");
      setCommand("");
      setArgs("");
      setUrl("");
      setTried(false);
    },
  });
  const settings: Settings =
    kind === "stdio"
      ? { kind, command: command.trim(), args: argumentsIn(args) }
      : { kind, url: url.trim() };
  const wrong = {
    name: NAME.test(name.trim()) && !name.includes("__") ? null : words.tools.nameWrong,
    command: kind === "http" || command.trim() !== "" ? null : words.tools.noCommand,
    url: kind === "stdio" || /^https?:\/\/./i.test(url.trim()) ? null : words.tools.urlWrong,
  };
  return (
    <div className="space-y-3">
      <TextField
        label={words.tools.addName}
        value={name}
        onChange={setName}
        isCode
        most={80}
        problem={isTried ? wrong.name : null}
      />
      <Choice
        label={words.tools.addKind}
        value={kind}
        options={[
          ["stdio", words.tools.program],
          ["http", words.tools.address],
        ]}
        onChange={(next) => setKind(next === "http" ? "http" : "stdio")}
      />
      {kind === "stdio" ? (
        <>
          <TextField
            label={words.tools.addCommand}
            value={command}
            onChange={setCommand}
            isCode
            most={300}
            problem={isTried ? wrong.command : null}
          />
          <div className="space-y-1">
            <label htmlFor={`${id}-args`} className="block text-sm font-semibold">
              {words.tools.addArgs}
            </label>
            <textarea
              id={`${id}-args`}
              value={args}
              onChange={(event) => setArgs(event.target.value)}
              rows={3}
              aria-describedby={`${id}-args-hint`}
              className="block w-full rounded-md border border-control bg-surface px-3 py-2 font-mono"
            />
            <p id={`${id}-args-hint`} className="text-sm text-muted">
              {words.tools.addArgsHint}
            </p>
          </div>
        </>
      ) : (
        <TextField
          label={words.tools.addUrl}
          value={url}
          onChange={setUrl}
          isCode
          most={300}
          problem={isTried ? wrong.url : null}
        />
      )}
      <Switch
        label={words.tools.replace}
        about={words.tools.replaceAbout}
        isOn={replaces}
        onChange={setReplaces}
      />
      <ConsequenceButton
        change={add}
        body={{ name: name.trim(), settings, replaces }}
        title={words.tools.addWrite}
        about={words.tools.addAbout}
        yes={words.tools.addWrite}
        done={words.tools.added}
        mayOpen={() => {
          setTried(true);
          return Object.values(wrong).every((problem) => problem === null);
        }}
      >
        {words.tools.addWrite}
      </ConsequenceButton>
    </div>
  );
}
