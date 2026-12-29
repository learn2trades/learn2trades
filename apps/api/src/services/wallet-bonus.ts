import { UserStatus, type Prisma } from "@prisma/client";

export const REFERRAL_BONUS_TYPES = ["STARTER", "INTERN", "EXPLORER", "MASTERY"] as const;

const BONUS_TYPES_BY_LEVEL = new Map<
  number,
  { type: string; amountPaise: number; minimumSponsorLevel: number }[]
>([
  [1, [{ type: "STARTER", amountPaise: 25_000, minimumSponsorLevel: 0 }]],
  [
    2,
    [
      { type: "STARTER", amountPaise: 25_000, minimumSponsorLevel: 0 },
      { type: "INTERN", amountPaise: 25_000, minimumSponsorLevel: 2 },
    ],
  ],
  [
    3,
    [
      { type: "STARTER", amountPaise: 25_000, minimumSponsorLevel: 0 },
      { type: "EXPLORER", amountPaise: 75_000, minimumSponsorLevel: 3 },
    ],
  ],
  [
    4,
    [
      { type: "STARTER", amountPaise: 25_000, minimumSponsorLevel: 0 },
      { type: "MASTERY", amountPaise: 225_000, minimumSponsorLevel: 4 },
    ],
  ],
]);
const BONUS_RELEASE_DELAY_MS = 24 * 60 * 60 * 1000;

export function calculatePercentagePaise(grossPaise: number, percent: number) {
  if (!Number.isSafeInteger(grossPaise) || grossPaise < 0) {
    throw new Error("Gross paise must be a non-negative integer");
  }
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
    throw new Error("Percentage must be between 0 and 100");
  }
  return Math.floor((grossPaise * percent + 50) / 100);
}

export function bonusPlatformFeePercent() {
  const value = Number(process.env.BONUS_PLATFORM_FEE_PERCENT ?? 10);
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : 10;
}

export async function awardActivationBonus(
  transaction: Prisma.TransactionClient,
  input: {
    recipientSponsorId: string | null;
    orderId: string;
  },
): Promise<void> {
  if (!input.recipientSponsorId) return;

  const lockedSponsors = await transaction.$queryRaw<
    Array<{ id: string; level: number; status: string }>
  >`SELECT id, level, status FROM users WHERE id = ${input.recipientSponsorId} FOR UPDATE`;
  const sponsor = lockedSponsors[0];
  const order = await transaction.order.findUnique({
    where: { id: input.orderId },
    select: { package: { select: { level: true } } },
  });
  if (!sponsor || !order) {
    throw new Error("Activation sponsor or order was not available for bonus evaluation");
  }

  const bonuses = BONUS_TYPES_BY_LEVEL.get(order.package.level);
  if (!bonuses) {
    throw new Error(`Unsupported activation package level: ${order.package.level}`);
  }

  const now = new Date();
  const refundable = order.package.level === 1;
  const availableAt = refundable ? new Date(now.getTime() + BONUS_RELEASE_DELAY_MS) : now;
  for (const bonus of bonuses) {
    const eligible =
      sponsor.status.toLowerCase() === UserStatus.ACTIVE.toLowerCase() &&
      sponsor.level >= bonus.minimumSponsorLevel;
    let qualifiedByOrderId: string | null = null;
    if (eligible) {
      const qualificationLevel = Math.max(1, bonus.minimumSponsorLevel);
      const qualificationOrders = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT o.id
          FROM orders o
          INNER JOIN packages p ON p.id = o.package_id
          WHERE o.user_id = ${sponsor.id}
            AND o.status = 'paid'
            AND o.activated_at IS NOT NULL
            AND p.level = ${qualificationLevel}
          ORDER BY o.activated_at DESC, o.id DESC
          LIMIT 1 FOR UPDATE`;
      qualifiedByOrderId = qualificationOrders[0]?.id ?? null;
    }
    const entry = await transaction.ledgerEntry.create({
      data: {
        beneficiaryId: sponsor.id,
        type: bonus.type,
        amountPaise: bonus.amountPaise,
        grossPaise: eligible ? bonus.amountPaise : 0,
        feePaise: eligible ? calculatePercentagePaise(bonus.amountPaise, bonusPlatformFeePercent()) : 0,
        netPaise: eligible
          ? bonus.amountPaise -
            calculatePercentagePaise(bonus.amountPaise, bonusPlatformFeePercent())
          : 0,
        sourceOrderId: input.orderId,
        qualifiedByOrderId,
        status: eligible ? "PENDING" : "WASHED_OUT",
        availableAt: eligible ? availableAt : null,
      },
    });

    if (eligible && refundable) {
      await transaction.job.create({
        data: {
          type: "bonus.release",
          payload: { ledgerEntryId: entry.id },
          runAt: availableAt,
          uniqueKey: `bonus:release:${entry.id}`,
        },
      });
    }
  }
}
