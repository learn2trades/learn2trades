import { Prisma, PrismaClient, UserStatus } from "@prisma/client";
import { withTransaction } from "../src/lib/transaction.js";
import { generateReferralCode, hashSeedPassword } from "./seed-utils.js";

const prisma = new PrismaClient();

const packages = [
  { level: 1, name: "Starter", pricePaise: 59_900, refundFeePaise: 9_900 },
  { level: 2, name: "Intern", pricePaise: 119_900, refundFeePaise: 0 },
  { level: 3, name: "Explorer", pricePaise: 249_900, refundFeePaise: 0 },
  { level: 4, name: "Mastery", pricePaise: 599_900, refundFeePaise: 0 },
] as const;

const bonusRules = [
  { type: "STARTER", amountPaise: 25_000 },
  { type: "INTERN", amountPaise: 25_000 },
  { type: "EXPLORER", amountPaise: 75_000 },
  { type: "MASTERY", amountPaise: 225_000 },
] as const;

function requiredEnvironmentValue(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set to run the database seed.`);
  }

  return value;
}

function configuredGstRate(): Prisma.Decimal {
  const value = process.env.GST_RATE ?? "18";
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value)) {
    throw new Error("GST_RATE must be a number from 0 to 100 with up to 2 decimals.");
  }

  const rate = new Prisma.Decimal(value);
  if (rate.lessThan(0) || rate.greaterThan(100)) {
    throw new Error("GST_RATE must be between 0 and 100.");
  }

  return rate;
}

async function availableReferralCode(transaction: Prisma.TransactionClient) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const referralCode = generateReferralCode();
    const existing = await transaction.user.findUnique({
      where: { referralCode },
      select: { id: true },
    });
    if (!existing) {
      return referralCode;
    }
  }

  throw new Error("Could not generate an unused root referral code.");
}

async function seed() {
  const adminPasswordHash = await hashSeedPassword(requiredEnvironmentValue("SEED_ADMIN_PASSWORD"));
  const rootMemberPasswordHash = await hashSeedPassword(
    requiredEnvironmentValue("SEED_ROOT_MEMBER_PASSWORD"),
  );
  const gstRate = configuredGstRate();

  await withTransaction(prisma, async (transaction) => {
    for (const item of packages) {
      await transaction.package.upsert({
        where: { level: item.level },
        create: { ...item, gstRate },
        update: {
          name: item.name,
          pricePaise: item.pricePaise,
          refundFeePaise: item.refundFeePaise,
          gstRate,
        },
      });
    }

    for (const rule of bonusRules) {
      await transaction.bonusRule.upsert({
        where: { type: rule.type },
        create: rule,
        update: { amountPaise: rule.amountPaise, enabled: true },
      });
    }

    await transaction.admin.upsert({
      where: { loginId: "corporate" },
      create: {
        name: "admin",
        loginId: "corporate",
        passwordHash: adminPasswordHash,
        mustChangePassword: true,
      },
      update: {},
    });

    const rootMember = await transaction.user.upsert({
      where: { userId: "LT0000001" },
      create: {
        userId: "LT0000001",
        fullName: "Learn2Trades",
        email: "learn2trades.com@gmail.com",
        passwordHash: rootMemberPasswordHash,
        referralCode: await availableReferralCode(transaction),
        level: 4,
        status: UserStatus.ACTIVE,
        mustChangePassword: true,
      },
      update: {},
      select: { id: true },
    });

    for (const tier of [1, 2, 3, 4]) {
      await transaction.matrixNode.upsert({
        where: { tier_userId: { tier, userId: rootMember.id } },
        create: {
          tier,
          userId: rootMember.id,
          sequenceNo: 1,
        },
        update: {},
      });
    }
  });

  console.info("Database seed completed.");
}

seed()
  .catch((error: unknown) => {
    console.error("Database seed failed.", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
