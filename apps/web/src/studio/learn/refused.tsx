import type { PageProps } from "../../app/page-entry.ts";
import { NotBuilt } from "./not-built.tsx";

export default function Refused(_: PageProps) {
  return <NotBuilt path="/learn/refused" inTerminal="history --changes" />;
}
