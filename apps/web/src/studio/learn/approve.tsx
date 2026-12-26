import type { PageProps } from "../../app/page-entry.ts";
import { NotBuilt } from "./not-built.tsx";

export default function Approve(_: PageProps) {
  return <NotBuilt path="/learn/approve" inTerminal="evolve" />;
}
