/** The places where a command of the model can run besides the local sandbox (plan H9). Each one is a plugin of kind backend. */
export { DOCKER_FLAG, DOCKER_SOURCE, dockerTool } from "./docker.ts";
export type { Container, Place, Remote } from "./place.ts";
export { SSH_FLAG, SSH_SOURCE, sshTool } from "./ssh.ts";
