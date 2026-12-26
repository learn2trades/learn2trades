import { randomInt } from "node:crypto";
import argon2 from "argon2";
import { UserStatus, type Prisma, type PrismaClient } from "@prisma/client";
import {
  createRegistrationSchema,
  DEFAULT_REGISTRATION_EMAIL_DOMAINS,
  parseRegistrationEmailDomains,
} from "@learn2trades/shared";
import { prisma } from "../lib/prisma.js";
import { withTransaction } from "../lib/transaction.js";

const REFERRAL_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const MAX_IDENTIFIER_ATTEMPTS = 10;

export class InvalidRegistrationError extends Error {}
export class ReferralUnavailableError extends Error {}
class IdentifierCollisionError extends Error {}

export function generateRegistrationUserId(): string {
  let number = randomInt(1, 10_000_000);
  while (number === 1) {
    number = randomInt(1, 10_000_000);
  }
  return `LT${String(number).padStart(7, "0")}`;
}

export function generateRegistrationReferralCode(): string {
  let code = "";
  do {
    code = Array.from(
      { length: 7 },
      () => REFERRAL_ALPHABET[randomInt(REFERRAL_ALPHABET.length)],
    ).join("");
  } while (!/\d/.test(code));
  return code;
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export async function findActiveReferralSponsor(referralCode: string) {
  if (!/^(?=.*\d)[a-z0-9]{7}$/.test(referralCode)) {
    return null;
  }
  const sponsor = await prisma.user.findUnique({
    where: { referralCode },
    select: { fullName: true, status: true },
  });
  return sponsor?.status === UserStatus.ACTIVE
    ? {
        fullName: sponsor.fullName,
        allowedEmailDomains:
          process.env.REGISTRATION_ALLOWED_EMAIL_DOMAINS === undefined
            ? [...DEFAULT_REGISTRATION_EMAIL_DOMAINS]
            : parseRegistrationEmailDomains(process.env.REGISTRATION_ALLOWED_EMAIL_DOMAINS),
      }
    : null;
}

export async function registerMember(
  input: unknown,
  dependencies: {
    database?: PrismaClient;
    generateUserId?: () => string;
    generateReferralCode?: () => string;
    hashPassword?: (password: string) => Promise<string>;
    allowedEmailDomains?: readonly string[];
  } = {},
) {
  const allowedEmailDomains =
    dependencies.allowedEmailDomains ??
    parseRegistrationEmailDomains(process.env.REGISTRATION_ALLOWED_EMAIL_DOMAINS);
  const parsed = createRegistrationSchema(allowedEmailDomains).safeParse(input);
  if (!parsed.success) {
    throw new InvalidRegistrationError(
      parsed.error.issues[0]?.message ?? "Invalid registration details",
    );
  }

  const { referralCode, password, fullName, mobile, email } = parsed.data;
  const passwordHash = await (
    dependencies.hashPassword ?? ((value) => argon2.hash(value, { type: argon2.argon2id }))
  )(password);
  const database = dependencies.database ?? prisma;
  const makeUserId = dependencies.generateUserId ?? generateRegistrationUserId;
  const makeReferralCode = dependencies.generateReferralCode ?? generateRegistrationReferralCode;

  for (let attempt = 0; attempt < MAX_IDENTIFIER_ATTEMPTS; attempt += 1) {
    const userId = makeUserId();
    const newReferralCode = makeReferralCode();
    try {
      return await withTransaction(database, async (transaction: Prisma.TransactionClient) => {
        const sponsor = await transaction.user.findUnique({
          where: { referralCode },
          select: { id: true, status: true },
        });
        if (!sponsor || sponsor.status !== UserStatus.ACTIVE) {
          throw new ReferralUnavailableError("Referral link is invalid or inactive");
        }

        const [existingUserId, existingReferralCode] = await Promise.all([
          transaction.user.findUnique({ where: { userId }, select: { id: true } }),
          transaction.user.findUnique({
            where: { referralCode: newReferralCode },
            select: { id: true },
          }),
        ]);
        if (existingUserId || existingReferralCode) {
          throw new IdentifierCollisionError();
        }

        const user = await transaction.user.create({
          data: {
            userId,
            fullName,
            mobile: `+91${mobile}`,
            email,
            passwordHash,
            referralCode: newReferralCode,
            sponsorId: sponsor.id,
            status: UserStatus.INACTIVE,
          },
          select: { id: true, userId: true },
        });
        await transaction.consent.create({
          data: {
            userId: user.id,
            consentType: "terms_and_privacy",
            version: "registration-v1",
          },
        });
        return { userId: user.userId, email };
      });
    } catch (error) {
      if (error instanceof IdentifierCollisionError || isUniqueConstraintError(error)) {
        continue;
      }
      throw error;
    }
  }

  throw new Error("Could not allocate a unique user ID and referral code");
}
