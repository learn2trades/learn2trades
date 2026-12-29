import "dotenv/config";
import { randomInt, randomUUID } from "node:crypto";
import { UserStatus } from "@prisma/client";
import { prisma } from "../src/lib/prisma.js";
import { assertSafeMatrixTestDatabase } from "../src/services/matrix-test-data-guard.js";
import { processMatrixPlacements } from "../src/services/matrix.js";

const ROOT_MEMBER_USER_ID = "LT0000001";
const SAMPLE_EMAIL_PREFIX = "matrix-test-";
const PACKAGE_PRICES = [59_900, 119_900, 249_900, 599_900];

function parseCount(args: string[]) {
  const index = args.indexOf("--count");
  if (index < 0) return 30;
  const count = Number(args[index + 1]);
  if (!Number.isInteger(count) || count < 1 || count > 10_000) {
    throw new Error("--count must be a whole number between 1 and 10000");
  }
  return count;
}

async function assertNoUnplacedExistingActivations(sampleIds: string[] = []) {
  for (const tier of [1, 2, 3, 4]) {
    const pending = await prisma.order.findFirst({
      where: {
        status: "paid",
        activatedAt: { not: null },
        package: { level: tier },
        user: {
          id: { notIn: sampleIds },
          matrixNodes: { none: { tier } },
        },
      },
      select: { id: true },
    });
    if (pending) {
      throw new Error(
        "The test database contains unplaced paid activations; clean or place them before creating sample data",
      );
    }
  }
}

async function cleanSampleData() {
  const sampleUsers = await prisma.user.findMany({
    where: { email: { startsWith: SAMPLE_EMAIL_PREFIX } },
    orderBy: { createdAt: "desc" },
    select: { id: true, userId: true, sponsorId: true },
  });
  if (sampleUsers.length === 0) {
    console.info("No matrix test sample accounts were found.");
    return;
  }

  const ids = sampleUsers.map(({ id }) => id);
  const sampleNodes = await prisma.matrixNode.findMany({
    where: { userId: { in: ids } },
    orderBy: [{ tier: "asc" }, { sequenceNo: "desc" }],
    select: { id: true },
  });
  const nodeIds = sampleNodes.map(({ id }) => id);
  const externalChildren = await prisma.matrixNode.count({
    where: { parentId: { in: nodeIds }, userId: { notIn: ids } },
  });
  if (externalChildren > 0) {
    throw new Error("Cannot clean sample nodes that have non-sample members below them");
  }

  const sampleOrders = await prisma.order.findMany({
    where: { userId: { in: ids } },
    select: { id: true },
  });
  const orderIds = sampleOrders.map(({ id }) => id);
  for (const { id: nodeId } of sampleNodes) {
    await prisma.matrixNode.delete({ where: { id: nodeId } });
  }
  if (orderIds.length > 0) {
    await prisma.refund.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  }
  const usersById = new Map(sampleUsers.map((user) => [user.id, user]));
  const childCounts = new Map(sampleUsers.map((user) => [user.id, 0]));
  for (const user of sampleUsers) {
    if (user.sponsorId && childCounts.has(user.sponsorId)) {
      childCounts.set(user.sponsorId, (childCounts.get(user.sponsorId) ?? 0) + 1);
    }
  }
  const leaves = sampleUsers.filter((user) => childCounts.get(user.id) === 0).map(({ id }) => id);
  const deletionOrder: string[] = [];
  while (leaves.length > 0) {
    const id = leaves.pop();
    if (!id) continue;
    deletionOrder.push(id);
    const sponsorId = usersById.get(id)?.sponsorId;
    if (!sponsorId || !childCounts.has(sponsorId)) continue;
    const remaining = (childCounts.get(sponsorId) ?? 1) - 1;
    childCounts.set(sponsorId, remaining);
    if (remaining === 0) leaves.push(sponsorId);
  }
  if (deletionOrder.length !== sampleUsers.length) {
    throw new Error("Sample account sponsor relationships contain a cycle");
  }
  for (const id of deletionOrder) {
    await prisma.user.delete({ where: { id } });
  }
  console.info(`Removed ${sampleUsers.length} matrix test sample accounts and their orders.`);
}

async function createSampleData(count: number) {
  const root = await prisma.user.findUnique({
    where: { userId: ROOT_MEMBER_USER_ID },
    select: { id: true },
  });
  if (!root) throw new Error("Seed LT0000001 before creating matrix test sample data");

  await assertNoUnplacedExistingActivations();

  const runId = randomUUID().replaceAll("-", "").slice(0, 10);
  const accounts: Array<{
    id: string;
    userId: string;
    email: string;
    referralCode: string;
    sponsorId: string;
    level: number;
  }> = [];
  const usedUserIds = new Set<string>();
  const now = new Date();
  for (let index = 0; index < count; index += 1) {
    let userId: string;
    do {
      userId = `LT${String(randomInt(1_000_000, 10_000_000)).padStart(7, "0")}`;
    } while (usedUserIds.has(userId));
    usedUserIds.add(userId);
    accounts.push({
      id: randomUUID().replaceAll("-", "").slice(0, 30),
      userId,
      email: `${SAMPLE_EMAIL_PREFIX}${runId}-${index}@example.test`,
      referralCode: `${randomUUID().replaceAll("-", "").slice(0, 6)}9`,
      sponsorId: index === 0 ? root.id : (accounts[index - 1]?.id ?? root.id),
      level: (index % 4) + 1,
    });
  }

  const packages = await prisma.package.findMany({
    where: { level: { in: [1, 2, 3, 4] } },
    select: { id: true, level: true },
  });
  const packageByLevel = new Map(packages.map((item) => [item.level, item.id]));
  if ([1, 2, 3, 4].some((level) => !packageByLevel.has(level))) {
    throw new Error("All four package levels must be seeded before creating sample activations");
  }
  await prisma.user.createMany({
    data: accounts.map((account) => ({
      id: account.id,
      userId: account.userId,
      fullName: `TEST MATRIX SAMPLE ${account.userId}`,
      email: account.email,
      passwordHash: "sample-account-disabled",
      referralCode: account.referralCode,
      sponsorId: account.sponsorId,
      level: account.level,
      status: UserStatus.ACTIVE,
      createdAt: now,
      updatedAt: now,
    })),
  });
  const baseActivationTime = new Date(now.getTime() - (count + 48) * 60 * 60 * 1000);
  await prisma.order.createMany({
    data: accounts.map((account, index) => {
      const activatedAt = new Date(baseActivationTime.getTime() + index * 1000);
      return {
        id: `matrix-test-${runId}-${String(index).padStart(5, "0")}`,
        userId: account.id,
        packageId: packageByLevel.get(account.level)!,
        pricePaise: PACKAGE_PRICES[account.level - 1]!,
        refundFeePaise: 0,
        gstRate: 18,
        status: "paid",
        activatedAt,
        refundEligibleUntil: new Date(activatedAt.getTime() + 24 * 60 * 60 * 1000),
        createdAt: activatedAt,
        updatedAt: activatedAt,
      };
    }),
  });

  const sampleIds = accounts.map(({ id }) => id);
  await assertNoUnplacedExistingActivations(sampleIds);
  const placementTime = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const placement = await processMatrixPlacements(placementTime);
  console.info(
    `Created ${count} TEST MATRIX SAMPLE accounts across all four package levels; placed ${placement.placed} matrix nodes.`,
  );
}

async function main() {
  const databaseName = assertSafeMatrixTestDatabase(process.env.DATABASE_URL, process.env.NODE_ENV);
  const connectedName = await prisma.$queryRaw<Array<{ databaseName: string }>>`
    SELECT DATABASE() AS databaseName
  `;
  if (connectedName[0]?.databaseName !== databaseName) {
    throw new Error("Connected database does not match the test database in DATABASE_URL");
  }

  if (process.argv.includes("--cleanup")) {
    await cleanSampleData();
    return;
  }
  await createSampleData(parseCount(process.argv.slice(2)));
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
