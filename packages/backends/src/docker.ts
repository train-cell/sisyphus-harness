/** The tool for a command in a container (plan H9, D71). The container itself is the work of the kernel. */
import type { KernelAccess, Tool } from "@harness/tools";
import { type Container, placeTool } from "./place.ts";

export const DOCKER_SOURCE = "backend:docker";
export const DOCKER_FLAG = {
  flag_id: "backend.docker",
  what: "Lets a run ask for a command in one of the containers that you have stored (`places`). You are asked about every single one, and Docker has to run already",
} as const;

export function dockerTool(kernel: KernelAccess, places: readonly Container[]): Tool {
  return placeTool(kernel, {
    name: "container_run",
    source: DOCKER_SOURCE,
    permission: "container_run",
    line: "container_run: runs a command in a Docker container that the user has prepared",
    description:
      "Runs a command, given as a program and its words, in a new container. It sees the project folder and nothing else of this computer, and has no network and no root. In a folder with a closed place, such as .git, it can make no new file. folder is one of the project.",
    places,
    tell: ({ image, access }) =>
      `image ${image.split("@")[0]}, ${access === "write" ? "may change what this run may change" : "only reads the project"}`,
    notBegun: (said) => ["ERR_SANDBOX_UNAVAILABLE", said],
  });
}
