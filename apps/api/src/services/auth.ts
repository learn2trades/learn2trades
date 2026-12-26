import { createHmac, randomBytes } from "node:crypto";

export function hashToken(token: string): string {
  return createHmac("sha256", process.env.JWT_REFRESH_SECRET ?? "fallback-refresh-secret")
    .update(token)
    .digest("hex");
}

function base32Decode(value: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of value.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(length = 20): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = randomBytes(length);
  let result = "";
  for (const byte of bytes) {
    result += alphabet[byte % alphabet.length];
  }
  return result;
}

export function verifyTotp(secret: string, code: string, timestamp = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) {
    return false;
  }
  const counter = Math.floor(timestamp / 30_000);
  for (const offset of [-1, 0, 1]) {
    const counterBuffer = Buffer.alloc(8);
    counterBuffer.writeBigUInt64BE(BigInt(counter + offset));
    const digest = createHmac("sha1", base32Decode(secret)).update(counterBuffer).digest();
    const offsetIndex = digest[digest.length - 1]! & 0x0f;
    const binary =
      ((digest[offsetIndex]! & 0x7f) << 24) |
      ((digest[offsetIndex + 1]! & 0xff) << 16) |
      ((digest[offsetIndex + 2]! & 0xff) << 8) |
      (digest[offsetIndex + 3]! & 0xff);
    const expected = (binary % 1_000_000).toString().padStart(6, "0");
    if (expected === code) {
      return true;
    }
  }
  return false;
}

export function getTotpCounter(secret: string, code: string, timestamp = Date.now()) {
  if (!/^\d{6}$/.test(code)) {
    return null;
  }
  const counter = Math.floor(timestamp / 30_000);
  for (const offset of [-1, 0, 1]) {
    const counterBuffer = Buffer.alloc(8);
    counterBuffer.writeBigUInt64BE(BigInt(counter + offset));
    const digest = createHmac("sha1", base32Decode(secret)).update(counterBuffer).digest();
    const offsetIndex = digest[digest.length - 1]! & 0x0f;
    const binary =
      ((digest[offsetIndex]! & 0x7f) << 24) |
      ((digest[offsetIndex + 1]! & 0xff) << 16) |
      ((digest[offsetIndex + 2]! & 0xff) << 8) |
      (digest[offsetIndex + 3]! & 0xff);
    const expected = (binary % 1_000_000).toString().padStart(6, "0");
    if (expected === code) {
      return counter + offset;
    }
  }
  return null;
}

export function generateTotpCode(secret: string, timestamp = Date.now()): string {
  const counter = Math.floor(timestamp / 30_000);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", base32Decode(secret)).update(counterBuffer).digest();
  const offsetIndex = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offsetIndex]! & 0x7f) << 24) |
    ((digest[offsetIndex + 1]! & 0xff) << 16) |
    ((digest[offsetIndex + 2]! & 0xff) << 8) |
    (digest[offsetIndex + 3]! & 0xff);
  return (binary % 1_000_000).toString().padStart(6, "0");
}
