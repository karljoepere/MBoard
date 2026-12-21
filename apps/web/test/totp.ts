import { createHmac } from "node:crypto";

/**
 * Milestone 12b tests: an independent RFC 6238 code generator (HMAC-SHA1, 6 digits, 30 s), so
 * the tests act like an authenticator app with the setup key the page shows. Test-only.
 */
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/[\s=]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of clean) {
    const index = BASE32.indexOf(character);
    if (index < 0) throw new Error("Not a base32 setup key");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** The 6-digit code for the setup key at `time` (milliseconds since the epoch). */
export function totpCode(setupKey: string, time = Date.now(), period = 30): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 1000 / period)));
  const digest = createHmac("sha1", base32Decode(setupKey)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

/** The setup key from an `otpauth://` URI. */
export function setupKeyOf(uri: string): string {
  const key = new URL(uri).searchParams.get("secret");
  if (!key) throw new Error("No setup key in the URI");
  return key;
}
