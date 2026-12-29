import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { KycProfile } from "@prisma/client";

const KYC_ENCRYPTION_VERSION = "v1";
const KYC_AAD_PREFIX = "learn2trades:kyc";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export type KycDetails = {
  pan: string;
  accountHolderName: string;
  accountNumber: string;
  ifsc: string;
  upiNumber?: string;
  upiId?: string;
};

export class KycConfigurationError extends Error {}

function encryptionKey() {
  const configuredKey = process.env.KYC_ENCRYPTION_KEY?.trim();
  if (!configuredKey) {
    throw new KycConfigurationError("KYC encryption is not configured");
  }
  if (!/^[\da-fA-F]{64}$/.test(configuredKey)) {
    throw new KycConfigurationError("KYC encryption key must be 64 hexadecimal characters");
  }
  return Buffer.from(configuredKey, "hex");
}

function encrypt(value: string, key: Buffer, context: string) {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${KYC_AAD_PREFIX}:${context}:${KYC_ENCRYPTION_VERSION}`));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function decrypt(value: Buffer, key: Buffer, context: string) {
  if (value.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("Stored KYC data is incomplete");
  }
  const iv = value.subarray(0, IV_LENGTH);
  const authTag = value.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const ciphertext = value.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(`${KYC_AAD_PREFIX}:${context}:${KYC_ENCRYPTION_VERSION}`));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function encryptKycDetails(details: KycDetails) {
  const key = encryptionKey();
  const panHashKey = createHmac("sha256", key)
    .update(`${KYC_AAD_PREFIX}:pan-hash:${KYC_ENCRYPTION_VERSION}`)
    .digest();
  return {
    panCiphertext: encrypt(details.pan, key, "pan"),
    bankDataCiphertext: encrypt(
      JSON.stringify({
        accountHolderName: details.accountHolderName,
        accountNumber: details.accountNumber,
        ifsc: details.ifsc,
        upiNumber: details.upiNumber ?? "",
        upiId: details.upiId ?? "",
      }),
      key,
      "bank",
    ),
    panHash: createHmac("sha256", panHashKey).update(details.pan).digest("hex"),
    encryptionKeyVersion: KYC_ENCRYPTION_VERSION,
  };
}

export function decryptKycDetails(profile: Pick<
  KycProfile,
  "panCiphertext" | "bankDataCiphertext" | "encryptionKeyVersion"
>): KycDetails {
  if (
    !profile.panCiphertext ||
    !profile.bankDataCiphertext ||
    profile.encryptionKeyVersion !== KYC_ENCRYPTION_VERSION
  ) {
    throw new Error("Stored KYC data cannot be decrypted with the configured key version");
  }

  const key = encryptionKey();
  const bankData: unknown = JSON.parse(decrypt(Buffer.from(profile.bankDataCiphertext), key, "bank"));
  if (
    typeof bankData !== "object" ||
    bankData === null ||
    !("accountHolderName" in bankData) ||
    typeof bankData.accountHolderName !== "string" ||
    !("accountNumber" in bankData) ||
    typeof bankData.accountNumber !== "string" ||
    !("ifsc" in bankData) ||
    typeof bankData.ifsc !== "string"
  ) {
    throw new Error("Stored KYC bank data is invalid");
  }

  return {
    pan: decrypt(Buffer.from(profile.panCiphertext), key, "pan"),
    accountHolderName: bankData.accountHolderName,
    accountNumber: bankData.accountNumber,
    ifsc: bankData.ifsc,
    upiNumber: "upiNumber" in bankData && typeof bankData.upiNumber === "string" ? bankData.upiNumber : "",
    upiId: "upiId" in bankData && typeof bankData.upiId === "string" ? bankData.upiId : "",
  };
}

function maskName(name: string) {
  return name
    .split(/\s+/)
    .map((part) => `${part.slice(0, 1)}${"•".repeat(Math.max(2, part.length - 1))}`)
    .join(" ");
}

function maskNumber(value: string) {
  return `•••• ${value.slice(-4)}`;
}

export function maskKycDetails(details: KycDetails, updatedAt: Date) {
  return {
    pan: maskNumber(details.pan),
    accountHolderName: maskName(details.accountHolderName),
    accountNumber: maskNumber(details.accountNumber),
    ifsc: "•••••••••••",
    upiNumber: details.upiNumber ? `•••• ${details.upiNumber.slice(-4)}` : "",
    upiId: details.upiId ? `••••${details.upiId.slice(-4)}` : "",
    updatedAt,
  };
}
