import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;

export type CredentialKind =
  | "client_id"
  | "streaming_username"
  | "access_token"
  | "id_token"
  | "refresh_token"
  | "device_code"
  | "code_verifier"
  | "user_code";

export type CredentialContext = {
  ownerId: string;
  connectionId: string;
  kind: CredentialKind;
};

export type CredentialKeyring = {
  activeVersion: number;
  keys: ReadonlyMap<number, Uint8Array>;
};

function additionalData(context: CredentialContext, version: number): Buffer {
  return Buffer.from(
    `mboard-bmw-credential\0v${version}\0${context.ownerId}\0${context.connectionId}\0${context.kind}`,
    "utf8"
  );
}

export function parseCredentialKeyring(value: string, activeVersion: number): CredentialKeyring {
  const keys = new Map<number, Uint8Array>();
  for (const entry of value.split(",")) {
    const [rawVersion, encoded, ...extra] = entry.trim().split(":");
    if (!rawVersion || !encoded || extra.length > 0 || !/^\d+$/.test(rawVersion)) {
      throw new Error("BMW credential keyring is malformed.");
    }
    const version = Number(rawVersion);
    const key = Buffer.from(encoded, "base64");
    if (key.length !== 32) throw new Error("Each BMW credential key must contain 32 bytes.");
    if (keys.has(version)) throw new Error("BMW credential key versions must be unique.");
    keys.set(version, key);
  }
  if (!keys.has(activeVersion)) throw new Error("The active BMW credential key is unavailable.");
  return { activeVersion, keys };
}

export function encryptCredential(
  plaintext: string,
  context: CredentialContext,
  keyring: CredentialKeyring
): string {
  if (!plaintext) throw new Error("Credential plaintext must not be empty.");
  const key = keyring.keys.get(keyring.activeVersion);
  if (!key) throw new Error("The active BMW credential key is unavailable.");
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce);
  cipher.setAAD(additionalData(context, keyring.activeVersion));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    `v${keyring.activeVersion}`,
    nonce.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url")
  ].join(".");
}

/** The stored credential can't be read with this keyring (a missing or different key). */
export class CredentialUnreadableError extends Error {
  override readonly name = "CredentialUnreadableError";
}

export function decryptCredential(
  envelope: string,
  context: CredentialContext,
  keyring: CredentialKeyring
): string {
  const [versionLabel, nonceEncoded, tagEncoded, ciphertextEncoded, ...extra] = envelope.split(".");
  if (
    !versionLabel?.startsWith("v") ||
    !nonceEncoded ||
    !tagEncoded ||
    !ciphertextEncoded ||
    extra.length > 0
  ) {
    throw new CredentialUnreadableError("Encrypted BMW credential is malformed.");
  }
  const version = Number(versionLabel.slice(1));
  const key = keyring.keys.get(version);
  if (!Number.isSafeInteger(version) || !key) {
    throw new CredentialUnreadableError(
      "Encrypted BMW credential uses an unavailable key version."
    );
  }
  const nonce = Buffer.from(nonceEncoded, "base64url");
  const tag = Buffer.from(tagEncoded, "base64url");
  const ciphertext = Buffer.from(ciphertextEncoded, "base64url");
  if (nonce.length !== NONCE_BYTES || tag.length !== 16 || ciphertext.length === 0) {
    throw new CredentialUnreadableError("Encrypted BMW credential is malformed.");
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, nonce);
    decipher.setAAD(additionalData(context, version));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new CredentialUnreadableError("BMW credential authentication failed.");
  }
}

const SENSITIVE_KEY =
  /(?:access|refresh|id)[_-]?token|device[_-]?code|code[_-]?verifier|password|authorization/i;

export function redactCredentialFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactCredentialFields);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactCredentialFields(nested)
    ])
  );
}

export function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}
