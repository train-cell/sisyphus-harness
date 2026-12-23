/**
 * Keys come from a broker that the caller injects, and from nowhere else (plan 5.4). The runtime reads no key from the
 * environment and none from a login file. A secret never prints: only the transport asks for its value, and only while
 * it writes the one header that carries it.
 */
import { inspect } from "node:util";

export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /** The value, for the header of a request only. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return "[secret]";
  }

  toJSON(): string {
    return "[secret]";
  }

  [inspect.custom](): string {
    return "[secret]";
  }
}

export interface Credential {
  /** `bearer`: the header `authorization`. `api_key`: the header `x-api-key`. */
  readonly scheme: "bearer" | "api_key";
  readonly secret: Secret;
}

export interface CredentialRequest {
  readonly providerId: string;
  /** The key is sent to this origin and to no other. */
  readonly origin: string;
}

export interface CredentialBroker {
  /** The credential for one request, or null when the owner has given none for this provider. */
  credentialFor(request: CredentialRequest): Promise<Credential | null>;
}
