import { randomUUID } from "node:crypto";
import { JobStatus, LedgerEntryStatus, Prisma, UserStatus } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { withTransaction } from "../lib/transaction.js";
import { sendEmail } from "./email.js";
import { processMatrixPlacements } from "./matrix.js";
import { creditWithdrawWalletForRefund, releasePendingBonusesForOrder } from "./wallets.js";

const ROOT_MEMBER_USER_ID = "LT0000001";
const REFUND_RETRY_WAIT_MS = 2 * 60 * 60 * 1000;
const REFUND_RETRY_EXTENSION_MS = 2 * 60 * 60 * 1000;

export class RefundError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RefundError";
  }
}

export class RefundNotificationError extends Error {
  constructor() {
    super("Payer notification is queued for retry");
    this.name = "RefundNotificationError";
  }
}

function createId() {
  return randomUUID().replaceAll("-", "").slice(0, 30);
}

function refundNotificationKey(refundId: string) {
  return `refund:notify-payer:${refundId}`;
}

function readRefundId(payload: Prisma.JsonValue, jobId: string) {
  if (
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload) &&
    "refundId" in payload &&
    typeof payload.refundId === "string"
  ) {
    return payload.refundId;
  }
  throw new Error(`Refund notification job ${jobId} has an invalid refund reference`);
}

async function lockRows(transaction: Prisma.TransactionClient, query: Prisma.Sql) {
  await transaction.$queryRaw(query);
}

async function queuePayerNotification(
  transaction: Prisma.TransactionClient,
  refundId: string,
  now: Date,
) {
  const job = await transaction.job.create({
    data: {
      type: "refund.notify_payer",
      payload: { refundId },
      runAt: now,
      uniqueKey: refundNotificationKey(refundId),
    },
    select: { id: true },
  });
  return job.id;
}

async function finishDecisionNotification(jobId: string | null, replayed: boolean) {
  if (jobId && !replayed) {
    try {
      await processRefundNotificationJob(jobId);
    } catch (error) {
      if (!(error instanceof RefundNotificationError)) throw error;
    }
  }
  const job = jobId
    ? await prisma.job.findUnique({ where: { id: jobId }, select: { status: true } })
    : null;
  return job?.status === JobStatus.COMPLETED ? "sent" : (job?.status.toLowerCase() ?? "not_queued");
}

export async function getMemberRefundSummary(userId: string, now = new Date()) {
  const member = await prisma.user.findUnique({
    where: { id: userId },
    select: { userId: true, level: true, status: true },
  });
  if (!member) throw new RefundError(404, "Member not found");

  const [latestOrder, openRefund, refunds] = await Promise.all([
    member.userId === ROOT_MEMBER_USER_ID || member.status !== UserStatus.ACTIVE
      ? Promise.resolve(null)
      : prisma.order.findFirst({
          where: {
            userId,
            status: "paid",
            activatedAt: { not: null },
            refunds: { none: { status: "requested" } },
          },
          orderBy: [{ activatedAt: "desc" }, { id: "desc" }],
          select: {
            id: true,
            pricePaise: true,
            refundFeePaise: true,
            activatedAt: true,
            refundEligibleUntil: true,
            refundClosedAt: true,
            package: { select: { level: true, name: true } },
            contentAccess: { select: { id: true }, take: 1 },
            refunds: {
              where: { status: "declined" },
              orderBy: { declinedAt: "desc" },
              take: 1,
              select: { declinedAt: true, createdAt: true },
            },
            _count: { select: { refunds: { where: { status: "declined" } } } },
          },
        }),
    prisma.refund.findFirst({
      where: { openUserId: userId, status: "requested" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        amountPaise: true,
        feePaise: true,
        createdAt: true,
        order: { select: { package: { select: { name: true, level: true } } } },
      },
    }),
    prisma.refund.findMany({
      where: { order: { userId } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        amountPaise: true,
        feePaise: true,
        status: true,
        declineReason: true,
        declinedAt: true,
        resolvedAt: true,
        createdAt: true,
        payerNotifiedAt: true,
        order: {
          select: {
            package: { select: { name: true, level: true } },
            payer: { select: { userId: true, fullName: true } },
          },
        },
        creditNote: {
          select: {
            creditNoteNo: true,
            recipientName: true,
            invoiceNo: true,
            amountPaise: true,
            feePaise: true,
            gstRate: true,
            issuedAt: true,
          },
        },
      },
    }),
  ]);
  const eligibleOrder =
    latestOrder &&
    latestOrder.package.level === 1 &&
    latestOrder.package.level === member.level &&
    latestOrder.activatedAt &&
    latestOrder.refundEligibleUntil &&
    latestOrder.refundEligibleUntil > now &&
    latestOrder.refundClosedAt === null &&
    latestOrder.contentAccess.length === 0
      ? (() => {
          const lastDecline = latestOrder.refunds[0];
          const requestAvailableAt = lastDecline
            ? new Date(
                (lastDecline.declinedAt ?? lastDecline.createdAt).getTime() + REFUND_RETRY_WAIT_MS,
              )
            : null;
          return {
            id: latestOrder.id,
            packagePricePaise: latestOrder.pricePaise,
            feePaise: latestOrder.refundFeePaise,
            amountPaise: latestOrder.pricePaise - latestOrder.refundFeePaise,
            activatedAt: latestOrder.activatedAt,
            refundEligibleUntil: latestOrder.refundEligibleUntil,
            requestAvailableAt,
            canRequest: requestAvailableAt === null || requestAvailableAt <= now,
            declineCount: latestOrder._count.refunds,
            package: latestOrder.package,
          };
        })()
      : null;

  return { eligibleOrder, openRefund, refunds };
}

export async function listAdminRefunds() {
  const refunds = await prisma.refund.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      amountPaise: true,
      feePaise: true,
      status: true,
      declineReason: true,
      declinedAt: true,
      resolvedAt: true,
      createdAt: true,
      payerNotifiedAt: true,
      order: {
        select: {
          id: true,
          refundEligibleUntil: true,
          package: { select: { name: true, level: true } },
          user: { select: { userId: true, fullName: true } },
          payer: { select: { userId: true, fullName: true } },
          _count: { select: { refunds: { where: { status: "declined" } } } },
        },
      },
      creditNote: {
        select: {
          creditNoteNo: true,
          recipientName: true,
          invoiceNo: true,
          amountPaise: true,
          feePaise: true,
          gstRate: true,
          issuedAt: true,
        },
      },
    },
  });
  const notificationJobs = await prisma.job.findMany({
    where: {
      uniqueKey: { in: refunds.map(({ id }) => refundNotificationKey(id)) },
    },
    select: { uniqueKey: true, status: true },
  });
  const jobsByKey = new Map(notificationJobs.map((job) => [job.uniqueKey, job.status]));

  return refunds
    .map((refund) => ({
      ...refund,
      declineCount: refund.order._count.refunds,
      payerNotificationStatus: refund.payerNotifiedAt
        ? "sent"
        : (jobsByKey.get(refundNotificationKey(refund.id))?.toLowerCase() ?? "not_queued"),
    }))
    .sort(
      (left, right) =>
        Number(right.status === "requested") - Number(left.status === "requested") ||
        right.createdAt.getTime() - left.createdAt.getTime(),
    );
}

export async function requestPackageRefund(
  userId: string,
  orderId: string,
  idempotencyKey: string,
) {
  const scopedKey = `package-refund:${orderId}:${idempotencyKey}`;
  if (scopedKey.length > 191) {
    throw new RefundError(400, "A valid Idempotency-Key header is required");
  }

  const outcome = await withTransaction(prisma, async (transaction) => {
    const lockedMember = await transaction.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`,
    );
    if (lockedMember.length === 0) throw new RefundError(404, "Member not found");

    const lockedOrder = await transaction.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT id FROM orders WHERE id = ${orderId} AND user_id = ${userId} FOR UPDATE`,
    );
    if (lockedOrder.length === 0) {
      const orderExists = await transaction.order.findUnique({
        where: { id: orderId },
        select: { id: true },
      });
      throw new RefundError(orderExists ? 403 : 404, "This package refund is not available");
    }
    const existing = await transaction.refund.findUnique({
      where: { idempotencyKey: scopedKey },
      select: {
        id: true,
        orderId: true,
        openUserId: true,
        amountPaise: true,
        feePaise: true,
        status: true,
        createdAt: true,
        order: { select: { package: { select: { level: true } } } },
      },
    });
    if (existing) {
      if (existing.order.package.level !== 1) {
        throw new RefundError(409, "Only Starter activations are refundable");
      }
      if (existing.orderId !== orderId || (existing.openUserId && existing.openUserId !== userId)) {
        throw new RefundError(409, "Idempotency key was already used for another refund request");
      }
      return {
        refundId: existing.id,
        amountPaise: existing.amountPaise,
        feePaise: existing.feePaise,
        status: existing.status,
        createdAt: existing.createdAt,
        replayed: true,
      };
    }
    const openRequest = await transaction.refund.findFirst({
      where: { openUserId: userId, status: "requested" },
      select: { id: true },
    });
    if (openRequest)
      throw new RefundError(409, "You already have a pending package refund request");

    const member = await transaction.user.findUnique({
      where: { id: userId },
      select: { userId: true, fullName: true, level: true, status: true },
    });
    const order = await transaction.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        userId: true,
        payerId: true,
        pricePaise: true,
        refundFeePaise: true,
        gstRate: true,
        status: true,
        activatedAt: true,
        refundEligibleUntil: true,
        refundClosedAt: true,
        refundHoldUntil: true,
        package: { select: { level: true, name: true } },
        contentAccess: { select: { id: true }, take: 1 },
      },
    });
    if (!member || !order || order.userId !== userId) {
      throw new RefundError(404, "This package refund is not available");
    }
    if (order.package.level !== 1) {
      throw new RefundError(409, "Only Starter activations are refundable");
    }
    if (member.userId === ROOT_MEMBER_USER_ID) {
      throw new RefundError(403, "The root account does not have a refund right");
    }
    if (
      member.status !== UserStatus.ACTIVE ||
      member.level !== order.package.level ||
      order.status !== "paid"
    ) {
      throw new RefundError(409, "Only the latest active package can be refunded");
    }
    const latestOrder = await transaction.order.findFirst({
      where: { userId, status: "paid", activatedAt: { not: null } },
      orderBy: [{ activatedAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if (latestOrder?.id !== order.id) {
      throw new RefundError(409, "Only the latest active package can be refunded");
    }
    if (!order.activatedAt || !order.refundEligibleUntil) {
      throw new RefundError(409, "This package has no refund window");
    }
    if (order.contentAccess.length > 0) {
      throw new RefundError(409, "Package access has already ended the refund right");
    }
    if (order.refundClosedAt) {
      throw new RefundError(409, "The refund right has already closed");
    }
    const now = new Date();
    if (order.refundEligibleUntil <= now) {
      throw new RefundError(409, "The refund request period has ended");
    }

    const priorDeclines = await transaction.refund.findMany({
      where: { orderId, status: "declined" },
      orderBy: { declinedAt: "desc" },
      take: 1,
      select: { declinedAt: true, createdAt: true },
    });
    const retryAvailableAt = priorDeclines[0]
      ? new Date(
          (priorDeclines[0].declinedAt ?? priorDeclines[0].createdAt).getTime() +
            REFUND_RETRY_WAIT_MS,
        )
      : null;
    if (retryAvailableAt && retryAvailableAt > now) {
      throw new RefundError(
        409,
        `You can submit another request after ${retryAvailableAt.toISOString()}`,
      );
    }

    const qualifyingBonusCandidates = await transaction.ledgerEntry.findMany({
      where: {
        beneficiaryId: userId,
        qualifiedByOrderId: order.id,
        status: { in: [LedgerEntryStatus.PENDING, LedgerEntryStatus.AVAILABLE] },
      },
      select: { sourceOrderId: true },
    });
    const qualifyingSourceOrderIds = [
      ...new Set(qualifyingBonusCandidates.map(({ sourceOrderId }) => sourceOrderId)),
    ].sort();
    const qualifyingBonuses: Array<{
      id: string;
      sourceOrderId: string;
      status: string;
      sourceOrderStatus: string;
      refundEligibleUntil: Date | null;
      refundClosedAt: Date | null;
      refundHoldUntil: Date | null;
      hasContentAccess: number | bigint;
      hasOpenRefund: number | bigint;
    }> = [];
    if (qualifyingSourceOrderIds.length > 0) {
      await transaction.$queryRaw(
        Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(qualifyingSourceOrderIds)}) ORDER BY id FOR UPDATE`,
      );
      qualifyingBonuses.push(
        ...(await transaction.$queryRaw<typeof qualifyingBonuses>(
          Prisma.sql`SELECT entry.id,
              entry.source_order_id AS sourceOrderId,
              entry.status,
              source_order.status AS sourceOrderStatus,
              source_order.refund_eligible_until AS refundEligibleUntil,
              source_order.refund_closed_at AS refundClosedAt,
              source_order.refund_hold_until AS refundHoldUntil,
              EXISTS (
                SELECT 1 FROM content_access access WHERE access.order_id = source_order.id
              ) AS hasContentAccess,
              EXISTS (
                SELECT 1 FROM refunds held_refund
                WHERE held_refund.order_id = source_order.id
                  AND held_refund.status = 'requested'
              ) AS hasOpenRefund
            FROM ledger_entries entry
            INNER JOIN orders source_order ON source_order.id = entry.source_order_id
            WHERE entry.beneficiary_id = ${userId}
              AND entry.qualified_by_order_id = ${order.id}
              AND entry.status IN ('pending', 'available')
            ORDER BY source_order.id, entry.id
            FOR UPDATE`,
        )),
      );
    }

    const dueSourceOrderIds = [
      ...new Set(
        qualifyingBonuses
          .filter(
            (bonus) =>
              bonus.status === "pending" &&
              bonus.sourceOrderStatus === "paid" &&
              !bonus.hasOpenRefund &&
              !(bonus.refundHoldUntil && bonus.refundHoldUntil > now) &&
              (bonus.refundClosedAt !== null ||
                (bonus.refundEligibleUntil !== null && bonus.refundEligibleUntil <= now) ||
                Boolean(bonus.hasContentAccess)),
          )
          .map(({ sourceOrderId }) => sourceOrderId),
      ),
    ].sort();
    for (const sourceOrderId of dueSourceOrderIds) {
      const sourceOrder = qualifyingBonuses.find((bonus) => bonus.sourceOrderId === sourceOrderId);
      if (!sourceOrder) throw new Error("Due sponsor bonus package was not locked");
      if (sourceOrder.refundClosedAt === null) {
        await transaction.order.update({
          where: { id: sourceOrderId },
          data: {
            refundClosedAt:
              sourceOrder.refundEligibleUntil && sourceOrder.refundEligibleUntil <= now
                ? sourceOrder.refundEligibleUntil
                : now,
          },
        });
      }
      await releasePendingBonusesForOrder(transaction, sourceOrderId);
    }
    const availableQualifyingBonus = await transaction.ledgerEntry.findFirst({
      where: {
        beneficiaryId: userId,
        qualifiedByOrderId: order.id,
        status: LedgerEntryStatus.AVAILABLE,
      },
      select: { id: true },
    });
    if (availableQualifyingBonus) {
      return { rejection: "qualified_sponsor_bonus" as const };
    }

    const refundId = createId();
    const amountPaise = order.pricePaise - order.refundFeePaise;
    if (amountPaise <= 0) {
      throw new Error(`Refund fee exceeds the package price for order ${order.id}`);
    }
    const refund = await transaction.refund.create({
      data: {
        id: refundId,
        orderId: order.id,
        openUserId: userId,
        paymentId: null,
        amountPaise,
        feePaise: order.refundFeePaise,
        status: "requested",
        idempotencyKey: scopedKey,
        createdAt: now,
      },
    });
    await transaction.auditLog.create({
      data: {
        actorUserId: userId,
        action: "package_refund.requested",
        entityType: "refund",
        entityId: refund.id,
        metadata: {
          orderId: order.id,
          payerId: order.payerId,
          amountPaise,
          feePaise: order.refundFeePaise,
        },
        createdAt: now,
      },
    });
    return {
      rejection: null,
      refundId: refund.id,
      amountPaise,
      feePaise: order.refundFeePaise,
      status: refund.status,
      createdAt: refund.createdAt,
      replayed: false,
    };
  });

  if (outcome.rejection === "qualified_sponsor_bonus") {
    throw new RefundError(
      409,
      "A released sponsor bonus qualified through this package, so it cannot be refunded",
    );
  }
  return {
    refundId: outcome.refundId,
    amountPaise: outcome.amountPaise,
    feePaise: outcome.feePaise,
    status: outcome.status,
    createdAt: outcome.createdAt,
    replayed: outcome.replayed,
  };
}

async function readDecisionReference(refundId: string) {
  const reference = await prisma.refund.findUnique({
    where: { id: refundId },
    select: { orderId: true, order: { select: { userId: true } } },
  });
  if (!reference) throw new RefundError(404, "Refund request not found");
  return reference;
}

export async function acceptPackageRefund(refundId: string, adminId: string) {
  const reference = await readDecisionReference(refundId);
  const outcome = await withTransaction(prisma, async (transaction) => {
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM users WHERE id = ${reference.order.userId} FOR UPDATE`,
    );
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM orders WHERE id = ${reference.orderId} FOR UPDATE`,
    );
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM refunds WHERE id = ${refundId} FOR UPDATE`,
    );
    const refund = await transaction.refund.findUnique({
      where: { id: refundId },
      select: {
        id: true,
        orderId: true,
        openUserId: true,
        amountPaise: true,
        feePaise: true,
        status: true,
        order: {
          select: {
            id: true,
            userId: true,
            payerId: true,
            pricePaise: true,
            gstRate: true,
            status: true,
            refundClosedAt: true,
            package: { select: { level: true, name: true } },
            user: { select: { userId: true, fullName: true } },
            payer: { select: { userId: true } },
            invoices: { orderBy: { issuedAt: "desc" }, take: 1, select: { invoiceNo: true } },
          },
        },
        creditNote: { select: { creditNoteNo: true } },
      },
    });
    if (!refund) throw new RefundError(404, "Refund request not found");
    if (refund.order.package.level !== 1) {
      throw new RefundError(409, "Only Starter activations are refundable");
    }
    if (refund.status === "completed") {
      const job = await transaction.job.findUnique({
        where: { uniqueKey: refundNotificationKey(refund.id) },
        select: { id: true },
      });
      return {
        refundId: refund.id,
        amountPaise: refund.amountPaise,
        feePaise: refund.feePaise,
        status: refund.status,
        creditNoteNo: refund.creditNote?.creditNoteNo ?? null,
        notificationJobId: job?.id ?? null,
        replayed: true,
      };
    }
    if (refund.status !== "requested" || refund.openUserId !== refund.order.userId) {
      throw new RefundError(409, "This refund request has already been declined or resolved");
    }
    if (refund.order.status !== "paid" || refund.order.refundClosedAt !== null) {
      throw new RefundError(409, "The package refund right has already closed");
    }

    const pendingBonusRows = await transaction.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM ledger_entries
      WHERE status = 'pending'
        AND (source_order_id = ${refund.orderId} OR qualified_by_order_id = ${refund.orderId})
      ORDER BY id
      FOR UPDATE
    `;
    const bonusIds = pendingBonusRows.map(({ id }) => id);
    const packageJobKeys = [
      `invoice:generate:${refund.orderId}`,
      ...bonusIds.map((id) => `bonus:release:${id}`),
    ];
    if (packageJobKeys.length > 0) {
      await lockRows(
        transaction,
        Prisma.sql`SELECT id FROM jobs
          WHERE unique_key IN (${Prisma.join(packageJobKeys)})
            AND status IN ('pending', 'failed')
          ORDER BY id FOR UPDATE`,
      );
    }

    const now = new Date();
    await creditWithdrawWalletForRefund(
      transaction,
      refund.order.userId,
      refund.amountPaise,
      refund.id,
    );
    const cancelledBonuses =
      bonusIds.length > 0
        ? await transaction.ledgerEntry.updateMany({
            where: { id: { in: bonusIds }, status: LedgerEntryStatus.PENDING },
            data: { status: LedgerEntryStatus.CANCELLED },
          })
        : { count: 0 };
    const cancelledJobs = await transaction.job.updateMany({
      where: {
        uniqueKey: { in: packageJobKeys },
        status: { in: [JobStatus.PENDING, JobStatus.FAILED] },
      },
      data: { status: JobStatus.CANCELLED },
    });
    const closed = await transaction.order.updateMany({
      where: { id: refund.orderId, status: "paid", refundClosedAt: null },
      data: { status: "refunded", refundClosedAt: now, refundHoldUntil: null },
    });
    if (closed.count !== 1) {
      throw new RefundError(409, "The package refund right has already closed");
    }
    await transaction.contentAccess.deleteMany({ where: { orderId: refund.orderId } });
    await transaction.user.update({
      where: { id: refund.order.userId },
      data: {
        level: refund.order.package.level - 1,
        status: refund.order.package.level === 1 ? UserStatus.INACTIVE : UserStatus.ACTIVE,
      },
    });
    const invoice = refund.order.invoices[0];
    const creditNoteNo = `CN-${refund.orderId}`;
    await transaction.creditNote.create({
      data: {
        refundId: refund.id,
        orderId: refund.orderId,
        recipientUserId: refund.order.userId,
        creditNoteNo,
        invoiceNo: invoice?.invoiceNo,
        recipientName: refund.order.user.fullName,
        amountPaise: refund.amountPaise,
        feePaise: refund.feePaise,
        gstRate: refund.order.gstRate,
        issuedAt: now,
      },
    });
    await transaction.refund.update({
      where: { id: refund.id },
      data: { status: "completed", openUserId: null, resolvedAt: now },
    });
    await transaction.auditLog.create({
      data: {
        actorAdminId: adminId,
        action: "package_refund.accepted",
        entityType: "refund",
        entityId: refund.id,
        metadata: {
          orderId: refund.orderId,
          payerId: refund.order.payerId,
          recipientUserId: refund.order.user.userId,
          amountPaise: refund.amountPaise,
          feePaise: refund.feePaise,
          cancelledPendingBonusCount: cancelledBonuses.count,
          cancelledPendingJobCount: cancelledJobs.count,
          creditNoteNo,
        },
        createdAt: now,
      },
    });
    const notificationJobId = await queuePayerNotification(transaction, refund.id, now);
    return {
      refundId: refund.id,
      amountPaise: refund.amountPaise,
      feePaise: refund.feePaise,
      status: "completed",
      creditNoteNo,
      notificationJobId,
      replayed: false,
    };
  });
  await processMatrixPlacements();
  const payerNotificationStatus = await finishDecisionNotification(
    outcome.notificationJobId,
    outcome.replayed,
  );
  return { ...outcome, payerNotificationStatus };
}

export async function declinePackageRefund(refundId: string, adminId: string, reason: string) {
  const trimmedReason = reason.trim();
  if (!trimmedReason || trimmedReason.length > 500) {
    throw new RefundError(400, "A decline reason between 1 and 500 characters is required");
  }
  const reference = await readDecisionReference(refundId);
  const outcome = await withTransaction(prisma, async (transaction) => {
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM users WHERE id = ${reference.order.userId} FOR UPDATE`,
    );
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM orders WHERE id = ${reference.orderId} FOR UPDATE`,
    );
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM refunds WHERE id = ${refundId} FOR UPDATE`,
    );
    const refund = await transaction.refund.findUnique({
      where: { id: refundId },
      select: {
        id: true,
        orderId: true,
        openUserId: true,
        amountPaise: true,
        feePaise: true,
        status: true,
        declineReason: true,
        order: {
          select: {
            id: true,
            userId: true,
            refundEligibleUntil: true,
            status: true,
            package: { select: { level: true } },
          },
        },
      },
    });
    if (!refund) throw new RefundError(404, "Refund request not found");
    if (refund.order.package.level !== 1) {
      throw new RefundError(409, "Only Starter activations are refundable");
    }
    if (refund.status === "declined") {
      if (refund.declineReason !== trimmedReason) {
        throw new RefundError(409, "This refund request was already declined with another reason");
      }
      const job = await transaction.job.findUnique({
        where: { uniqueKey: refundNotificationKey(refund.id) },
        select: { id: true },
      });
      return {
        refundId: refund.id,
        amountPaise: refund.amountPaise,
        feePaise: refund.feePaise,
        status: refund.status,
        declineReason: refund.declineReason,
        notificationJobId: job?.id ?? null,
        replayed: true,
      };
    }
    if (refund.status !== "requested" || refund.openUserId !== refund.order.userId) {
      throw new RefundError(409, "This refund request has already been accepted or resolved");
    }
    const declineCount = await transaction.refund.count({
      where: { orderId: refund.orderId, status: "declined" },
    });
    if (declineCount >= 3) {
      throw new RefundError(409, "The maximum three declines for this activation has been reached");
    }
    if (refund.order.status !== "paid" || !refund.order.refundEligibleUntil) {
      throw new RefundError(409, "The package refund right has already closed");
    }

    const now = new Date();
    const retryAvailableAt = new Date(now.getTime() + REFUND_RETRY_WAIT_MS);
    const currentDeadline = refund.order.refundEligibleUntil;
    const updatedDeadline =
      currentDeadline > retryAvailableAt
        ? currentDeadline
        : new Date(retryAvailableAt.getTime() + REFUND_RETRY_EXTENSION_MS);
    await transaction.order.update({
      where: { id: refund.orderId },
      data: { refundEligibleUntil: updatedDeadline, refundHoldUntil: updatedDeadline },
    });
    await transaction.refund.update({
      where: { id: refund.id },
      data: {
        status: "declined",
        openUserId: null,
        declineReason: trimmedReason,
        declinedAt: now,
        resolvedAt: now,
      },
    });
    await transaction.auditLog.create({
      data: {
        actorAdminId: adminId,
        action: "package_refund.declined",
        entityType: "refund",
        entityId: refund.id,
        metadata: {
          orderId: refund.orderId,
          reason: trimmedReason,
          declineCount: declineCount + 1,
          retryAvailableAt: retryAvailableAt.toISOString(),
          refundEligibleUntil: updatedDeadline.toISOString(),
        },
        createdAt: now,
      },
    });
    const notificationJobId = await queuePayerNotification(transaction, refund.id, now);
    return {
      refundId: refund.id,
      amountPaise: refund.amountPaise,
      feePaise: refund.feePaise,
      status: "declined",
      declineReason: trimmedReason,
      declineCount: declineCount + 1,
      retryAvailableAt,
      refundEligibleUntil: updatedDeadline,
      notificationJobId,
      replayed: false,
    };
  });
  const payerNotificationStatus = await finishDecisionNotification(
    outcome.notificationJobId,
    outcome.replayed,
  );
  return { ...outcome, payerNotificationStatus };
}

export async function processRefundNotificationJob(jobId: string) {
  const claim = await withTransaction(prisma, async (transaction) => {
    await lockRows(transaction, Prisma.sql`SELECT id FROM jobs WHERE id = ${jobId} FOR UPDATE`);
    const job = await transaction.job.findUnique({ where: { id: jobId } });
    if (
      !job ||
      job.type !== "refund.notify_payer" ||
      (job.status !== JobStatus.PENDING && job.status !== JobStatus.FAILED)
    ) {
      return null;
    }
    const refundId = readRefundId(job.payload, job.id);
    await transaction.job.update({
      where: { id: job.id },
      data: {
        status: JobStatus.RUNNING,
        lockedAt: new Date(),
        attempts: { increment: 1 },
        lastError: null,
      },
    });
    return { refundId };
  });
  if (!claim) return false;

  const refund = await prisma.refund.findUnique({
    where: { id: claim.refundId },
    select: {
      id: true,
      amountPaise: true,
      feePaise: true,
      status: true,
      declineReason: true,
      declinedAt: true,
      order: {
        select: {
          package: { select: { name: true } },
          user: { select: { fullName: true, userId: true } },
          payer: { select: { email: true, userId: true } },
        },
      },
      creditNote: { select: { creditNoteNo: true } },
    },
  });
  if (!refund || !refund.order.payer?.email) {
    throw new Error(`Refund notification job ${jobId} has no payer record`);
  }

  let subject: string;
  let text: string;
  if (refund.status === "completed") {
    subject = "Learn 2 Trades package refund accepted";
    text = `The refund for ${refund.order.package.name} (${refund.order.user.userId}) has been accepted. ${(
      refund.amountPaise / 100
    ).toFixed(
      2,
    )} rupees were credited to ${refund.order.user.fullName}'s Withdraw wallet; this is not a cash or gateway refund. The separately recorded refund fee is ${(
      refund.feePaise / 100
    ).toFixed(2)} rupees. GST credit note: ${refund.creditNote?.creditNoteNo ?? "unavailable"}.`;
  } else if (refund.status === "declined" && refund.declinedAt) {
    const retryAvailableAt = new Date(refund.declinedAt.getTime() + REFUND_RETRY_WAIT_MS);
    subject = "Learn 2 Trades package refund declined";
    text = `The refund request for ${refund.order.package.name} (${refund.order.user.userId}) was declined. Reason: ${refund.declineReason ?? "No reason provided"}. The member may submit another request after ${retryAvailableAt.toISOString()}.`;
  } else {
    throw new Error(`Refund notification job ${jobId} references an unresolved request`);
  }

  try {
    await sendEmail({ to: refund.order.payer.email, subject, text });
  } catch {
    await withTransaction(prisma, async (transaction) => {
      await lockRows(transaction, Prisma.sql`SELECT id FROM jobs WHERE id = ${jobId} FOR UPDATE`);
      await transaction.job.updateMany({
        where: { id: jobId, status: JobStatus.RUNNING },
        data: {
          status: JobStatus.FAILED,
          lockedAt: null,
          lastError: "Payer email delivery failed",
        },
      });
    });
    console.error(JSON.stringify({ event: "refund_payer_notification_failed", jobId }));
    throw new RefundNotificationError();
  }

  await withTransaction(prisma, async (transaction) => {
    await lockRows(transaction, Prisma.sql`SELECT id FROM jobs WHERE id = ${jobId} FOR UPDATE`);
    const currentJob = await transaction.job.findUnique({ where: { id: jobId } });
    if (!currentJob || currentJob.status !== JobStatus.RUNNING) return;
    await transaction.job.update({
      where: { id: jobId },
      data: { status: JobStatus.COMPLETED, lockedAt: null, lastError: null },
    });
    await transaction.refund.update({
      where: { id: claim.refundId },
      data: { payerNotifiedAt: new Date() },
    });
  });
  return true;
}

export async function processDueRefundNotifications(now = new Date(), batchSize = 100) {
  const jobs = await prisma.job.findMany({
    where: {
      type: "refund.notify_payer",
      status: { in: [JobStatus.PENDING, JobStatus.FAILED] },
      runAt: { lte: now },
    },
    orderBy: [{ runAt: "asc" }, { id: "asc" }],
    take: batchSize,
    select: { id: true },
  });
  let sent = 0;
  for (const { id } of jobs) {
    if (await processRefundNotificationJob(id)) sent += 1;
  }
  return sent;
}
