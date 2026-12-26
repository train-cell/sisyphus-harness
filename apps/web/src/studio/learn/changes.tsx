import type { PageProps } from "../../app/page-entry.ts";
import { NotBuilt } from "./not-built.tsx";

export default function Changes(_: PageProps) {
  return <NotBuilt path="/learn" inTerminal="history --changes" />;
}
