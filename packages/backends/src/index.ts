/** The places where a command of the model can run besides the local sandbox (plan H9). Each one is a plugin of kind backend. */
export { type DockerOptions, dockerTool, MISSING_TEXT } from "./docker.ts";
export {
  type ContainerCommand,
  type DockerDecision,
  dockerDecision,
  type SshDecision,
  sshDecision,
} from "./organ.ts";
export { SSH_MISSING_TEXT, type SshOptions, sshTool } from "./ssh.ts";
