/**
 * The Docker decision (organ `docker`): one request becomes the one argv of `docker run` or it is refused. The function reads no
 * file and starts nothing, so every refusal is tested with its own input. The paths are fake (`/Users/example`), as the guide asks.
 */
import { describe, expect, it } from "vitest";
import { dockerDecision } from "../src/organ.ts";

const { run } = await dockerDecision();

const DIGEST = `library/node@sha256:${"a".repeat(64)}`;
const HOME = "/Users/example";
const PROJECT = "/Users/example/projects/demo";
const SOCKETS = ["/var/run/docker.sock", `${HOME}/.docker/run/docker.sock`];

/** A request that is fine. Each case changes one member of it. */
function request(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "harness-task-1",
    image: DIGEST,
    command: ["node", "--version"],
    minutes: 5,
    workspace: PROJECT,
    workspace_real: PROJECT,
    project: PROJECT,
    home: HOME,
    sockets: SOCKETS,
    ...changes,
  };
}

async function refusalOf(input: unknown): Promise<string> {
  try {
    await run(input);
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  }
  return "accepted";
}

describe("docker arguments", () => {
  it("builds one argv that mounts only the workspace, with no network, no root and every limit", async () => {
    const answer = await run(request());
    expect(answer.argv).toEqual([
      "docker",
      "run",
      "--rm",
      "--init",
      "--name",
      "harness-task-1",
      "--label",
      "harness.owner=harness",
      "--network=none",
      "--user",
      "65534:65534",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--memory=1024m",
      "--memory-swap=1024m",
      "--cpus=1",
      "--pids-limit=128",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=64m",
      "--stop-timeout=5",
      "--mount",
      `type=bind,source=${PROJECT},target=/work,readonly`,
      "--workdir",
      "/work",
      DIGEST,
      "node",
      "--version",
    ]);
    expect(answer.teardown).toEqual(["docker", "rm", "-f", "harness-task-1"]);
    expect(answer.timeout_ms).toBe(5 * 60_000);
  });

  it("mounts the folder for writing only when the access says write", async () => {
    const answer = await run(request({ access: "write" }));
    expect(answer.argv).toContain(`type=bind,source=${PROJECT},target=/work`);
    expect(answer.argv.join(" ")).not.toContain("readonly");
  });

  it("starts in a folder of the workspace, and a Greek folder name is kept as it is", async () => {
    const folder = `${PROJECT}/έργο/κώδικας`;
    const answer = await run(
      request({ workspace: folder, workspace_real: folder, folder: "src/μονάδες" }),
    );
    expect(answer.argv).toContain(`type=bind,source=${folder},target=/work,readonly`);
    expect(answer.argv[answer.argv.indexOf("--workdir") + 1]).toBe("/work/src/μονάδες");
  });

  it("keeps a Greek and a mixed text of the command word for word", async () => {
    const answer = await run(
      request({ command: ["echo", "Γειά σου, κόσμε", "mixed ελληνικά 42"] }),
    );
    expect(answer.argv.slice(-3)).toEqual(["echo", "Γειά σου, κόσμε", "mixed ελληνικά 42"]);
  });

  it.each([
    ["the home folder itself", { workspace: HOME, workspace_real: HOME }, "ERR_MOUNT_HOME"],
    [
      "a folder that holds the home folder",
      { workspace: "/Users", workspace_real: "/Users" },
      "ERR_MOUNT_HOME",
    ],
    ["the root folder", { workspace: "/", workspace_real: "/", project: "/" }, "ERR_MOUNT_ROOT"],
    [
      "the Docker socket itself",
      {
        workspace: "/var/run/docker.sock",
        workspace_real: "/var/run/docker.sock",
        project: "/var/run",
      },
      "ERR_MOUNT_SOCKET",
    ],
    [
      "a folder that holds the Docker socket",
      { workspace: "/var/run", workspace_real: "/var/run", project: "/var/run" },
      "ERR_MOUNT_SOCKET",
    ],
    [
      "a link that leads somewhere else",
      { workspace: `${PROJECT}/link`, workspace_real: `${PROJECT}/other` },
      "ERR_MOUNT_LINK",
    ],
    [
      "a folder outside the project",
      { workspace: `${HOME}/projects/other`, workspace_real: `${HOME}/projects/other` },
      "ERR_MOUNT_OUTSIDE",
    ],
    [
      "a folder with the keys of the person",
      {
        workspace: `${HOME}/.ssh`,
        workspace_real: `${HOME}/.ssh`,
        project: HOME,
      },
      "ERR_MOUNT_SECRET",
    ],
    [
      "a folder whose name has a comma, which would split the mount option",
      { workspace: `${PROJECT}/a,b`, workspace_real: `${PROJECT}/a,b` },
      "ERR_MOUNT_PATH",
    ],
    ["a device", { devices: ["/dev/fuse"] }, "ERR_DEVICE"],
    ["the privileged flag", { privileged: true }, "ERR_PRIVILEGED"],
    ["an added capability", { capabilities: ["NET_ADMIN"] }, "ERR_CAPABILITY"],
    ["all capabilities", { capabilities: ["ALL"] }, "ERR_CAPABILITY"],
    ["the host network", { network: "host" }, "ERR_NETWORK_HOST"],
    ["a bridge network", { network: "bridge" }, "ERR_NETWORK"],
    ["the root user by number", { user: "0:0" }, "ERR_USER_ROOT"],
    ["the root user by name", { user: "root" }, "ERR_USER_ROOT"],
    ["an image without a digest", { image: "library/node:latest" }, "ERR_IMAGE"],
    [
      "an image with a path back",
      { image: `library/../node@sha256:${"a".repeat(64)}` },
      "ERR_PATH_TRAVERSAL",
    ],
    ["a command word that is an option", { command: ["--privileged", "node"] }, "ERR_COMMAND"],
    ["a command that is one text", { command: "node --version" }, "ERR_COMMAND"],
    ["a time of zero minutes", { minutes: 0 }, "ERR_TIME"],
    ["a time of 61 minutes", { minutes: 61 }, "ERR_TIME"],
    ["a memory limit that is too big", { memory_mb: 99_999 }, "ERR_LIMIT"],
    ["a mount that is asked for in the request", { mounts: ["/"] }, "ERR_FIELD"],
    ["a folder above the workspace", { folder: "../etc" }, "ERR_FOLDER"],
    ["a folder that is absolute", { folder: "/etc" }, "ERR_FOLDER"],
    ["a name with a space", { name: "two words" }, "ERR_NAME"],
    ["no name", { name: undefined }, "ERR_NAME"],
    [
      "a sign that nobody sees in a command word",
      { command: ["node", "a\u200bb"] },
      "ERR_HIDDEN_CHARACTER",
    ],
    ["a control sign in a command word", { command: ["node", "a\u0007b"] }, "ERR_CONTROL"],
    ["an empty input", undefined, "ERR_SHAPE"],
  ])("refuses %s", async (_, changes, code) => {
    const input = changes === undefined ? undefined : request(changes);
    expect(await refusalOf(input)).toBe(code);
  });

  it("refuses a list as the input", async () => {
    expect(await refusalOf([])).toBe("ERR_SHAPE");
  });

  it("refuses an input that is not in the list of fields, whatever its value", async () => {
    expect(await refusalOf(request({ workdir: "/" }))).toBe("ERR_FIELD");
  });
});
