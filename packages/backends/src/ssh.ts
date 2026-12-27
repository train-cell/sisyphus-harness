/** The tool for a command on another computer (plan H9, D71). The line to it, the key and the clean-up are the work of the kernel. */
import type { KernelAccess, Tool } from "@harness/tools";
import { placeTool, type Remote } from "./place.ts";

export const SSH_SOURCE = "backend:ssh";
export const SSH_FLAG = {
  flag_id: "backend.ssh",
  what: "Lets a run ask for a command on one of the other computers that you have stored (`places`). You are asked about every single one, and there it can do what your user there can do",
} as const;

export function sshTool(kernel: KernelAccess, places: readonly Remote[]): Tool {
  return placeTool(kernel, {
    name: "remote_run",
    source: SSH_SOURCE,
    permission: "remote_shell",
    line: "remote_run: runs a command on another computer over SSH that the user has prepared",
    description:
      "Runs a command, given as a program and its words, on another computer. It starts in the folder of the place, and folder is one below that. Files of this project are not there unless somebody has put them there.",
    places,
    tell: ({ host, user }) => `${user} on ${host}`,
    notBegun: reasonOf,
  });
}

/** Why nothing has begun there, in words that say what to do. It never says how to accept another key. */
function reasonOf(said: string): readonly [code: string, text: string] {
  if (/Host key verification failed|HOST IDENTIFICATION HAS CHANGED/u.test(said)) {
    return [
      "ERR_HOST_KEY",
      "The computer that answers has another key than the one in the entry of the place, so it may be another computer. Nothing was run. Only the user can look into this.",
    ];
  }
  // `ssh` names the ways that are left in brackets. A folder there that is closed is "denied" too, and without them.
  if (/Permission denied \(/u.test(said)) {
    return [
      "ERR_AUTH_FAILED",
      "The other computer does not accept the key of this place. Nothing was run. The user has to add its public half there (places list shows it).",
    ];
  }
  return ["ERR_CONNECTION", said];
}
