/**
 * Which hosts are this machine (plan §13). An address counts by its value and not by how its text begins:
 * a name such as 127.example.com is an outside name.
 */
import net from "node:net";

const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

export function isLoopback(host: string): boolean {
  const address = host.split("%")[0] ?? host;
  const family = net.isIP(address);
  if (family === 0) return host.toLowerCase() === "localhost";
  return LOOPBACK.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** Host and port of an http or https URL. Null for anything else: it opens no connection by itself. */
export function urlTarget(text: string): { host: string; port: number } | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const defaultPort = url.protocol === "http:" ? 80 : 443;
  // A URL writes an IPv6 address in brackets; a socket takes it without them.
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  return { host, port: url.port === "" ? defaultPort : Number(url.port) };
}
