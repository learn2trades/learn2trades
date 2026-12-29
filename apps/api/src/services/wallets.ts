import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import argon2 from "argon2";
import {
  JobStatus,
  LedgerEntryStatus,
  Prisma,
  QrTopUpStatus,
  UserStatus,
  WalletDirection,
  WalletType,
} from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { withTransaction } from "../lib/transaction.js";
import { awardActivationBonus, REFERRAL_BONUS_TYPES } from "./wallet-bonus.js";
import { processMatrixPlacements } from "./matrix.js";
import { decryptKycDetails } from "./kyc.js";

const MAX_PAISA = 4_294_967_295;
export const MAX_TOPUP_SCREENSHOT_BYTES = 10 * 1024 * 1024;
export const MAX_COMPANY_QR_BYTES = 2 * 1024 * 1024;

function privateScreenshotPath() {
  const configuredDirectory = process.env.QR_TOPUP_STORAGE_DIR?.trim();
  if (process.env.NODE_ENV === "production" && !configuredDirectory) {
    throw new WalletError(503, "Private top-up screenshot storage is not configured");
  }
  return configuredDirectory || path.join(os.tmpdir(), "learn2trades-private-topups");
}

export class WalletError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "WalletError";
  }
}

export interface UploadedScreenshot {
  path: string;
  originalname: string;
  mimetype: string;
  size: number;
}

export type UploadedCompanyQr = UploadedScreenshot;

function walletConfigValue(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function withdrawalMinimumPaise() {
  return walletConfigValue("WITHDRAWAL_MINIMUM_PAISE", 50_000);
}

function withdrawalStepPaise() {
  return walletConfigValue("WITHDRAWAL_STEP_PAISE", 50_000);
}

function withdrawalDeductionPercent() {
  return walletConfigValue("WITHDRAWAL_DEDUCTION_PERCENT", 5);
}

export function percentagePaise(amountPaise: number, percent: number) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 0) {
    throw new WalletError(400, "Enter a valid amount in paise");
  }
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new WalletError(400, "Invalid percentage configuration");
  }
  return Math.floor((amountPaise * percent + 50) / 100);
}

export function validateTransferOrWithdrawalAmount(amountPaise: number) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise > MAX_PAISA) {
    throw new WalletError(400, "Enter a valid amount in paise");
  }
  const minimum = withdrawalMinimumPaise();
  const step = withdrawalStepPaise();
  if (amountPaise < minimum) {
    throw new WalletError(400, `The minimum amount is Rs. ${minimum / 100}`);
  }
  if (amountPaise % step !== 0) {
    throw new WalletError(400, `Amount must be a multiple of Rs. ${step / 100}`);
  }
}

function isDuplicate(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

async function ensureWallet(
  transaction: Prisma.TransactionClient,
  userId: string,
  type: WalletType,
) {
  return transaction.wallet.upsert({
    where: { userId_type: { userId, type } },
    create: { userId, type },
    update: {},
  });
}

async function lockRows(transaction: Prisma.TransactionClient, query: Prisma.Sql) {
  await transaction.$queryRaw(query);
}

async function changeWalletBalance(
  transaction: Prisma.TransactionClient,
  walletId: string,
  direction: WalletDirection,
  amountPaise: number,
) {
  const change = direction === WalletDirection.CREDIT ? amountPaise : -amountPaise;
  const result = await transaction.wallet.updateMany({
    where: {
      id: walletId,
      ...(direction === WalletDirection.DEBIT ? { balancePaise: { gte: amountPaise } } : {}),
    },
    data: { balancePaise: { increment: change } },
  });
  if (result.count !== 1) {
    throw new WalletError(409, "Insufficient wallet balance");
  }
}

async function writeWalletEntry(
  transaction: Prisma.TransactionClient,
  input: {
    walletId: string;
    direction: WalletDirection;
    amountPaise: number;
    type: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
  },
) {
  await transaction.walletTransaction.create({ data: input });
}

export async function creditWithdrawWalletForRefund(
  transaction: Prisma.TransactionClient,
  userId: string,
  amountPaise: number,
  refundId: string,
) {
  const wallet = await ensureWallet(transaction, userId, WalletType.WITHDRAW);
  await lockRows(
    transaction,
    Prisma.sql`SELECT id FROM wallets WHERE id = ${wallet.id} FOR UPDATE`,
  );
  await changeWalletBalance(transaction, wallet.id, WalletDirection.CREDIT, amountPaise);
  await writeWalletEntry(transaction, {
    walletId: wallet.id,
    direction: WalletDirection.CREDIT,
    amountPaise,
    type: "PACKAGE_REFUND",
    referenceType: "refund",
    referenceId: refundId,
    idempotencyKey: `package-refund:${refundId}`,
  });
}

type BonusReleaseResult = "released" | "not_pending" | "not_due" | "held";

async function releasePendingBonusEntry(
  transaction: Prisma.TransactionClient,
  ledgerEntryId: string,
  dueAt?: Date,
  releaseImmediately = false,
): Promise<BonusReleaseResult> {
  const candidate = await transaction.ledgerEntry.findUnique({
    where: { id: ledgerEntryId },
    select: { sourceOrderId: true, qualifiedByOrderId: true },
  });
  if (!candidate) {
    throw new Error(`Bonus release references a missing ledger entry: ${ledgerEntryId}`);
  }
  const orderIds = [
    ...new Set(
      [candidate.sourceOrderId, candidate.qualifiedByOrderId].filter(
        (id): id is string => id !== null,
      ),
    ),
  ].sort();
  await lockRows(
    transaction,
    Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`,
  );
  await lockRows(
    transaction,
    Prisma.sql`SELECT id FROM ledger_entries WHERE id = ${ledgerEntryId} FOR UPDATE`,
  );
  const entry = await transaction.ledgerEntry.findUnique({ where: { id: ledgerEntryId } });
  if (!entry) {
    throw new Error(`Bonus release references a missing ledger entry: ${ledgerEntryId}`);
  }
  if (entry.status !== LedgerEntryStatus.PENDING) return "not_pending";
  if (!entry.availableAt) {
    throw new Error(`Pending bonus ${entry.id} has no release time`);
  }
  if (dueAt && entry.availableAt > dueAt) return "not_due";

  const relatedOrderIds = [
    ...new Set(
      [entry.sourceOrderId, entry.qualifiedByOrderId].filter((id): id is string => id !== null),
    ),
  ];
  const [openRefund, relatedOrders] = await Promise.all([
    transaction.refund.findFirst({
      where: { orderId: { in: relatedOrderIds }, status: "requested" },
      select: { id: true },
    }),
    transaction.order.findMany({
      where: { id: { in: relatedOrderIds } },
      select: { refundClosedAt: true, refundHoldUntil: true },
    }),
  ]);
  const releaseTime = dueAt ?? new Date();
  if (
    !releaseImmediately &&
    (openRefund ||
      relatedOrders.some(
        (order) =>
          order.refundClosedAt === null &&
          order.refundHoldUntil !== null &&
          order.refundHoldUntil > releaseTime,
      ))
  ) {
    return "held";
  }

  const changed = await transaction.ledgerEntry.updateMany({
    where: {
      id: entry.id,
      status: LedgerEntryStatus.PENDING,
      ...(dueAt ? { availableAt: { lte: dueAt } } : {}),
    },
    data: { status: LedgerEntryStatus.AVAILABLE },
  });
  if (changed.count !== 1) return "not_pending";

  const wallet = await ensureWallet(transaction, entry.beneficiaryId, WalletType.WITHDRAW);
  await lockRows(
    transaction,
    Prisma.sql`SELECT id FROM wallets WHERE id = ${wallet.id} FOR UPDATE`,
  );
  const creditPaise =
    entry.netPaise > 0 ? entry.netPaise : entry.amountPaise;
  await changeWalletBalance(transaction, wallet.id, WalletDirection.CREDIT, creditPaise);
  await writeWalletEntry(transaction, {
    walletId: wallet.id,
    direction: WalletDirection.CREDIT,
    amountPaise: creditPaise,
    type: "REFERRAL_BONUS",
    referenceType: "ledger_entry",
    referenceId: entry.id,
    idempotencyKey: `bonus-release:${entry.id}`,
  });
  return "released";
}

export async function releasePendingBonusesForOrder(
  transaction: Prisma.TransactionClient,
  orderId: string,
  options: { releaseImmediately?: boolean } = {},
) {
  const entries = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM ledger_entries
    WHERE source_order_id = ${orderId} AND status = 'pending'
    ORDER BY id FOR UPDATE
  `;
  let released = 0;
  for (const { id } of entries) {
    const result = await releasePendingBonusEntry(
      transaction,
      id,
      undefined,
      options.releaseImmediately ?? false,
    );
    if (result === "released") {
      released += 1;
      await transaction.job.updateMany({
        where: { uniqueKey: `bonus:release:${id}`, status: JobStatus.PENDING },
        data: { status: JobStatus.COMPLETED },
      });
    } else if (result === "not_pending") {
      await transaction.job.updateMany({
        where: { uniqueKey: `bonus:release:${id}`, status: JobStatus.PENDING },
        data: { status: JobStatus.COMPLETED },
      });
    }
  }
  return released;
}

export async function getWalletSummary(userId: string) {
  const [mainWallet, withdrawWallet] = await prisma.$transaction(async (transaction) =>
    Promise.all([
      ensureWallet(transaction, userId, WalletType.MAIN),
      ensureWallet(transaction, userId, WalletType.WITHDRAW),
    ]),
  );
  const [recentEntries, topUps, pendingBonuses, availableBonuses, bonusEntries] = await Promise.all(
    [
      prisma.walletTransaction.findMany({
        where: { wallet: { userId } },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: {
          id: true,
          direction: true,
          amountPaise: true,
          type: true,
          createdAt: true,
          wallet: { select: { type: true } },
        },
      }),
      prisma.qrTopUp.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          id: true,
          amountPaise: true,
          utr: true,
          status: true,
          reviewReason: true,
          rejectionReason: true,
          createdAt: true,
        },
      }),
      prisma.ledgerEntry.aggregate({
        where: { beneficiaryId: userId, status: LedgerEntryStatus.PENDING },
        _sum: { amountPaise: true },
      }),
      prisma.ledgerEntry.aggregate({
        where: { beneficiaryId: userId, status: LedgerEntryStatus.AVAILABLE },
        _sum: { amountPaise: true },
      }),
      prisma.ledgerEntry.findMany({
        where: { beneficiaryId: userId, type: { in: [...REFERRAL_BONUS_TYPES] } },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: {
          id: true,
          type: true,
          amountPaise: true,
          grossPaise: true,
          feePaise: true,
          netPaise: true,
          status: true,
          availableAt: true,
          createdAt: true,
          sourceOrder: {
            select: { package: { select: { level: true, name: true } } },
          },
        },
      }),
    ],
  );
  return {
    wallets: {
      main: { balancePaise: mainWallet.balancePaise },
      withdraw: { balancePaise: withdrawWallet.balancePaise },
    },
    pendingBonusPaise: pendingBonuses._sum.amountPaise ?? 0,
    availableBonusPaise: availableBonuses._sum.amountPaise ?? 0,
    bonusEntries: bonusEntries.map((entry) => ({
      id: entry.id,
      type: entry.type,
      amountPaise: entry.amountPaise,
      grossPaise: entry.grossPaise || entry.amountPaise,
      feePaise: entry.feePaise,
      netPaise: entry.netPaise || (entry.status === LedgerEntryStatus.WASHED_OUT || entry.status === LedgerEntryStatus.CANCELLED ? 0 : entry.amountPaise),
      status: entry.status,
      availableAt: entry.availableAt,
      createdAt: entry.createdAt,
      package: entry.sourceOrder.package,
    })),
    recentEntries: recentEntries.map((entry) => ({
      id: entry.id,
      wallet: entry.wallet.type,
      direction: entry.direction,
      amountPaise: entry.amountPaise,
      type: entry.type,
      createdAt: entry.createdAt,
    })),
    topUps,
  };
}

export async function releaseDueBonuses(now = new Date(), batchSize = 100) {
  const jobs = await prisma.job.findMany({
    where: { type: "bonus.release", status: JobStatus.PENDING, runAt: { lte: now } },
    orderBy: [{ runAt: "asc" }, { id: "asc" }],
    take: batchSize,
    select: { id: true },
  });
  let released = 0;

  for (const { id } of jobs) {
    const candidate = await prisma.job.findUnique({
      where: { id },
      select: { type: true, payload: true },
    });
    if (!candidate || candidate.type !== "bonus.release") continue;
    const candidatePayload = candidate.payload;
    const candidateLedgerEntryId =
      typeof candidatePayload === "object" &&
      candidatePayload !== null &&
      !Array.isArray(candidatePayload) &&
      "ledgerEntryId" in candidatePayload
        ? candidatePayload.ledgerEntryId
        : null;
    if (typeof candidateLedgerEntryId !== "string") {
      throw new Error(`Bonus release job ${id} has an invalid ledger entry reference`);
    }
    const candidateEntry = await prisma.ledgerEntry.findUnique({
      where: { id: candidateLedgerEntryId },
      select: { sourceOrderId: true, qualifiedByOrderId: true },
    });
    if (!candidateEntry) {
      throw new Error(`Bonus release job ${id} references a missing ledger entry`);
    }

    const didRelease = await withTransaction(prisma, async (transaction) => {
      const relatedOrderIds = [
        ...new Set(
          [candidateEntry.sourceOrderId, candidateEntry.qualifiedByOrderId].filter(
            (relatedOrderId): relatedOrderId is string => relatedOrderId !== null,
          ),
        ),
      ].sort();
      await lockRows(
        transaction,
        Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(relatedOrderIds)}) ORDER BY id FOR UPDATE`,
      );
      await lockRows(transaction, Prisma.sql`SELECT id FROM jobs WHERE id = ${id} FOR UPDATE`);
      const job = await transaction.job.findUnique({ where: { id } });
      if (!job || job.status !== JobStatus.PENDING || job.runAt > now) return false;

      const payload = job.payload;
      const ledgerEntryId =
        typeof payload === "object" &&
        payload !== null &&
        !Array.isArray(payload) &&
        "ledgerEntryId" in payload
          ? payload.ledgerEntryId
          : null;
      if (typeof ledgerEntryId !== "string") {
        throw new Error(`Bonus release job ${job.id} has an invalid ledger entry reference`);
      }
      if (ledgerEntryId !== candidateLedgerEntryId) {
        throw new Error(`Bonus release job ${job.id} changed its ledger entry reference`);
      }

      const sourceOrder = await transaction.order.findUnique({
        where: { id: candidateEntry.sourceOrderId },
        select: {
          userId: true,
          refundEligibleUntil: true,
          refundClosedAt: true,
          refundHoldUntil: true,
        },
      });
      if (!sourceOrder) {
        throw new Error(`Bonus release job ${job.id} references a missing package order`);
      }
      if (
        sourceOrder.refundClosedAt === null &&
        (sourceOrder.refundEligibleUntil === null || sourceOrder.refundEligibleUntil > now)
      ) {
        return false;
      }
      const openRefund = await transaction.refund.findFirst({
        where: { orderId: candidateEntry.sourceOrderId, status: "requested" },
        select: { id: true },
      });
      if (openRefund || (sourceOrder.refundHoldUntil && sourceOrder.refundHoldUntil > now)) {
        return false;
      }
      if (sourceOrder.refundClosedAt === null) {
        await transaction.order.update({
          where: { id: candidateEntry.sourceOrderId },
          data: { refundClosedAt: sourceOrder.refundEligibleUntil },
        });
      }

      const releaseResult = await releasePendingBonusEntry(transaction, ledgerEntryId, now);
      if (releaseResult === "not_due" || releaseResult === "held") return false;
      if (releaseResult === "not_pending") {
        await transaction.job.update({
          where: { id: job.id },
          data: { status: JobStatus.COMPLETED },
        });
        return false;
      }

      await transaction.job.update({
        where: { id: job.id },
        data: { status: JobStatus.COMPLETED },
      });
      return true;
    });
    if (didRelease) released += 1;
  }

  await processMatrixPlacements();
  return released;
}

function companyQrDirectory() {
  return path.join(privateScreenshotPath(), "company-payment-qrs");
}

export function detectCompanyQrImageType(file: UploadedCompanyQr, signature: Buffer) {
  const extension = path.extname(file.originalname).toLowerCase();
  const isPng =
    extension === ".png" &&
    file.mimetype === "image/png" &&
    signature.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg =
    [".jpg", ".jpeg"].includes(extension) &&
    file.mimetype === "image/jpeg" &&
    signature.length >= 3 &&
    signature.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const isWebp =
    extension === ".webp" &&
    file.mimetype === "image/webp" &&
    signature.length >= 12 &&
    signature.subarray(0, 4).toString("ascii") === "RIFF" &&
    signature.subarray(8, 12).toString("ascii") === "WEBP";
  if (isPng) return { extension: ".png", contentType: "image/png" };
  if (isJpeg)
    return { extension: extension === ".jpeg" ? ".jpeg" : ".jpg", contentType: "image/jpeg" };
  if (isWebp) return { extension: ".webp", contentType: "image/webp" };
  throw new WalletError(400, "Company QR must be a valid PNG, JPEG, or WebP image");
}

async function storeCompanyQrImage(file: UploadedCompanyQr) {
  if (file.size < 1 || file.size > MAX_COMPANY_QR_BYTES) {
    throw new WalletError(413, "Company QR image must be 2 MB or smaller");
  }
  const bytes = await readFile(file.path);
  if (bytes.length < 1 || bytes.length > MAX_COMPANY_QR_BYTES) {
    throw new WalletError(413, "Company QR image must be 2 MB or smaller");
  }
  const imageType = detectCompanyQrImageType(file, bytes.subarray(0, 12));
  const imageKey = `${randomUUID()}${imageType.extension}`;
  const directory = companyQrDirectory();
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, imageKey), bytes, { flag: "wx", mode: 0o600 });
  return { imageKey, contentType: imageType.contentType };
}

function companyQrFileName(id: number, imageKey: string) {
  if (!/^[\da-f-]{36}\.(?:png|jpe?g|webp)$/.test(imageKey)) {
    throw new Error("Stored company QR image key is invalid");
  }
  return `company-payment-qr-${id}${path.extname(imageKey)}`;
}

export async function getCurrentCompanyPaymentQr() {
  const current = await prisma.companyPaymentQr.findFirst({ orderBy: { id: "desc" } });
  if (!current) return null;
  return {
    id: current.id,
    payeeName: current.payeeName,
    upiId: current.upiId,
    bankName: current.bankName,
    bankAccountNumber: current.bankAccountNumber,
    bankIfsc: current.bankIfsc,
    contentType: current.contentType,
    createdAt: current.createdAt,
    imageUrl: "/wallets/company-qr/image",
    downloadName: companyQrFileName(current.id, current.imageKey),
  };
}

export async function listCompanyPaymentQrHistory() {
  const history = await prisma.companyPaymentQr.findMany({
    orderBy: { id: "desc" },
    include: { changedByAdmin: { select: { name: true, loginId: true } } },
  });
  return history.map((revision) => ({
    id: revision.id,
    payeeName: revision.payeeName,
    upiId: revision.upiId,
    bankName: revision.bankName,
    bankAccountNumber: revision.bankAccountNumber,
    bankIfsc: revision.bankIfsc,
    contentType: revision.contentType,
    createdAt: revision.createdAt,
    changedBy: revision.changedByAdmin,
    imageUrl: `/admin/wallets/company-qr/${revision.id}/image`,
    downloadName: companyQrFileName(revision.id, revision.imageKey),
  }));
}

export async function readCompanyPaymentQrImage(id?: number) {
  const qr =
    id === undefined
      ? await prisma.companyPaymentQr.findFirst({ orderBy: { id: "desc" } })
      : await prisma.companyPaymentQr.findUnique({ where: { id } });
  if (!qr) throw new WalletError(404, "Company QR image is not configured");
  companyQrFileName(qr.id, qr.imageKey);
  return {
    contentType: qr.contentType,
    bytes: await readFile(path.join(companyQrDirectory(), qr.imageKey)),
  };
}

export async function updateCompanyPaymentQr(input: {
  adminId: string;
  password: string;
  payeeName: string;
  upiId: string;
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  image: UploadedCompanyQr;
}) {
  const admin = await prisma.admin.findUnique({
    where: { id: input.adminId },
    select: { name: true, loginId: true, passwordHash: true },
  });
  if (!admin || !(await argon2.verify(admin.passwordHash, input.password))) {
    throw new WalletError(401, "Admin password confirmation failed");
  }
  const payeeName = input.payeeName.trim();
  const upiId = input.upiId.trim();
  const bankName = input.bankName?.trim() ?? "";
  const bankAccountNumber = input.bankAccountNumber?.trim() ?? "";
  const bankIfsc = input.bankIfsc?.trim().toUpperCase() ?? "";
  if (
    !payeeName ||
    payeeName.length > 160 ||
    !upiId ||
    upiId.length > 255 ||
    (bankAccountNumber && !/^[0-9]{9,18}$/.test(bankAccountNumber)) ||
    (bankIfsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankIfsc))
  ) {
    throw new WalletError(400, "Enter valid deposit payment details");
  }

  const { imageKey, contentType } = await storeCompanyQrImage(input.image);
  try {
    const revision = await prisma.$transaction(async (transaction) => {
      const created = await transaction.companyPaymentQr.create({
        data: {
          imageKey,
          contentType,
          payeeName,
          upiId,
          bankName,
          bankAccountNumber,
          bankIfsc,
          changedByAdminId: input.adminId,
        },
      });
      await transaction.auditLog.create({
        data: {
          actorAdminId: input.adminId,
          action: "company_payment_qr.replaced",
          entityType: "company_payment_qr",
          entityId: String(created.id),
          metadata: { payeeName, upiId, bankName, bankAccountNumber, bankIfsc, contentType, imageKey },
        },
      });
      return created;
    });
    return {
      id: revision.id,
      payeeName: revision.payeeName,
      upiId: revision.upiId,
      contentType: revision.contentType,
      createdAt: revision.createdAt,
      changedBy: { name: admin.name, loginId: admin.loginId },
      imageUrl: `/admin/wallets/company-qr/${revision.id}/image`,
      downloadName: companyQrFileName(revision.id, revision.imageKey),
    };
  } catch (error) {
    try {
      await rm(path.join(companyQrDirectory(), imageKey), { force: true });
    } catch (cleanupError) {
      console.error(
        JSON.stringify({
          event: "company_payment_qr_cleanup_failed",
          error: cleanupError instanceof Error ? cleanupError.name : "UnknownError",
        }),
      );
    }
    throw error;
  }
}

function detectScreenshotType(file: UploadedScreenshot, signature: Buffer) {
  const extension = path.extname(file.originalname).toLowerCase();
  const isPng =
    extension === ".png" &&
    file.mimetype === "image/png" &&
    signature.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg =
    [".jpg", ".jpeg"].includes(extension) &&
    file.mimetype === "image/jpeg" &&
    signature.length >= 3 &&
    signature.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const isWebp =
    extension === ".webp" &&
    file.mimetype === "image/webp" &&
    signature.length >= 12 &&
    signature.subarray(0, 4).toString("ascii") === "RIFF" &&
    signature.subarray(8, 12).toString("ascii") === "WEBP";
  if (isPng) return ".png";
  if (isJpeg) return ".jpg";
  if (isWebp) return ".webp";
  throw new WalletError(400, "Screenshot must be a valid PNG, JPEG, or WebP image");
}

async function storeScreenshot(file: UploadedScreenshot) {
  if (file.size < 1 || file.size > MAX_TOPUP_SCREENSHOT_BYTES) {
    throw new WalletError(413, "Screenshot must be 10 MB or smaller");
  }
  const bytes = await readFile(file.path);
  const extension = detectScreenshotType(file, bytes.subarray(0, 12));
  const key = `${randomUUID()}${extension}`;
  const directory = privateScreenshotPath();
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, key), bytes, { flag: "wx", mode: 0o600 });
  return key;
}

export async function readTopUpScreenshot(topUpId: string) {
  const topUp = await prisma.qrTopUp.findUnique({
    where: { id: topUpId },
    select: { screenshotKey: true },
  });
  if (!topUp) {
    throw new WalletError(404, "Top-up not found");
  }
  if (!/^[\da-f-]{36}\.(?:png|jpg|webp)$/.test(topUp.screenshotKey)) {
    throw new Error("Stored top-up screenshot key is invalid");
  }
  const contentType = topUp.screenshotKey.endsWith(".png")
    ? "image/png"
    : topUp.screenshotKey.endsWith(".webp")
      ? "image/webp"
      : "image/jpeg";
  return {
    contentType,
    bytes: await readFile(path.join(privateScreenshotPath(), topUp.screenshotKey)),
  };
}

export async function submitQrTopUp(input: {
  userId: string;
  amountPaise: number;
  utr: string;
  screenshot: UploadedScreenshot;
}) {
  if (
    !Number.isSafeInteger(input.amountPaise) ||
    input.amountPaise < 1 ||
    input.amountPaise > MAX_PAISA
  ) {
    throw new WalletError(400, "Enter a valid amount in paise");
  }
  if (!/^[A-Za-z0-9]{12,22}$/.test(input.utr)) {
    throw new WalletError(400, "Payment reference must contain 12 to 22 letters or digits");
  }
  const configuredQr = await prisma.companyPaymentQr.findFirst({
    select: { id: true },
  });
  if (!configuredQr) {
    throw new WalletError(503, "Payments are temporarily unavailable");
  }

  const screenshotKey = await storeScreenshot(input.screenshot);
  try {
    return await prisma.qrTopUp.create({
      data: {
        userId: input.userId,
        amountPaise: input.amountPaise,
        utr: input.utr,
        screenshotKey,
      },
      select: { id: true, amountPaise: true, utr: true, status: true, createdAt: true },
    });
  } catch (error) {
    try {
      await rm(path.join(privateScreenshotPath(), screenshotKey), { force: true });
    } catch (cleanupError) {
      console.error(
        JSON.stringify({
          event: "qr_topup_screenshot_cleanup_failed",
          error: cleanupError instanceof Error ? cleanupError.name : "UnknownError",
        }),
      );
    }
    if (isDuplicate(error)) {
      throw new WalletError(409, "This UTR has already been submitted");
    }
    throw error;
  }
}

export async function listAdminQrTopUps() {
  const topUps = await prisma.qrTopUp.findMany({
    orderBy: [{ status: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      amountPaise: true,
      utr: true,
      status: true,
      rejectionReason: true,
      createdAt: true,
      user: { select: { userId: true, fullName: true } },
      reviewedByAdmin: { select: { name: true } },
    },
  });
  return topUps.map((topUp) => ({
    ...topUp,
    screenshotUrl: `/admin/wallets/qr-top-ups/${topUp.id}/screenshot`,
  }));
}

function normalizeReviewReason(reason: string) {
  const value = reason.trim();
  if (!value || value.length > 500) {
    throw new WalletError(400, "Review reason must contain 1 to 500 characters");
  }
  return value;
}

export async function approveQrTopUp(topUpId: string, adminId: string, reason: string) {
  const reviewReason = normalizeReviewReason(reason);
  return withTransaction(prisma, async (transaction) => {
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM qr_top_ups WHERE id = ${topUpId} FOR UPDATE`,
    );
    const topUp = await transaction.qrTopUp.findUnique({ where: { id: topUpId } });
    if (!topUp) throw new WalletError(404, "Top-up not found");
    if (topUp.status !== QrTopUpStatus.PENDING) {
      throw new WalletError(409, "This top-up has already been reviewed");
    }

    const wallet = await ensureWallet(transaction, topUp.userId, WalletType.MAIN);
    await changeWalletBalance(transaction, wallet.id, WalletDirection.CREDIT, topUp.amountPaise);
    await writeWalletEntry(transaction, {
      walletId: wallet.id,
      direction: WalletDirection.CREDIT,
      amountPaise: topUp.amountPaise,
      type: "QR_TOPUP",
      referenceType: "qr_top_up",
      referenceId: topUp.id,
      idempotencyKey: `qr-top-up:${topUp.id}`,
    });
    return transaction.qrTopUp.update({
      where: { id: topUp.id },
      data: {
        status: QrTopUpStatus.APPROVED,
        reviewReason,
        reviewedByAdminId: adminId,
        reviewedAt: new Date(),
      },
      select: { id: true, amountPaise: true, status: true, reviewedAt: true },
    });
  });
}

export async function rejectQrTopUp(topUpId: string, adminId: string, reason: string) {
  const reviewReason = normalizeReviewReason(reason);
  return withTransaction(prisma, async (transaction) => {
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM qr_top_ups WHERE id = ${topUpId} FOR UPDATE`,
    );
    const topUp = await transaction.qrTopUp.findUnique({ where: { id: topUpId } });
    if (!topUp) throw new WalletError(404, "Top-up not found");
    if (topUp.status !== QrTopUpStatus.PENDING) {
      throw new WalletError(409, "This top-up has already been reviewed");
    }
    return transaction.qrTopUp.update({
      where: { id: topUp.id },
      data: {
        status: QrTopUpStatus.REJECTED,
        reviewReason,
        rejectionReason: reviewReason,
        reviewedByAdminId: adminId,
        reviewedAt: new Date(),
      },
      select: {
        id: true,
        amountPaise: true,
        status: true,
        rejectionReason: true,
        reviewedAt: true,
      },
    });
  });
}

export async function transferWithdrawToMain(userId: string, amountPaise: number, key: string) {
  validateTransferOrWithdrawalAmount(amountPaise);
  return withTransaction(prisma, async (transaction) => {
    const withdraw = await ensureWallet(transaction, userId, WalletType.WITHDRAW);
    const main = await ensureWallet(transaction, userId, WalletType.MAIN);
    const [first, second] = [withdraw.id, main.id].sort();
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM wallets WHERE id IN (${first}, ${second}) ORDER BY id FOR UPDATE`,
    );
    const lockedWallets = await transaction.$queryRaw<
      Array<{ id: string; balancePaise: number | bigint }>
    >(
      Prisma.sql`SELECT id, balance_paise AS balancePaise FROM wallets WHERE id IN (${first}, ${second}) ORDER BY id FOR UPDATE`,
    );
    const lockedWithdraw = lockedWallets.find((wallet) => wallet.id === withdraw.id);
    const lockedMain = lockedWallets.find((wallet) => wallet.id === main.id);
    if (!lockedWithdraw || !lockedMain) {
      throw new Error("Wallet rows were not available after acquiring their locks");
    }
    const withdrawBalancePaise = Number(lockedWithdraw.balancePaise);
    const mainBalancePaise = Number(lockedMain.balancePaise);
    const withdrawKey = `transfer:${userId}:${key}:withdraw`;
    const prior = await transaction.walletTransaction.findUnique({
      where: { idempotencyKey: withdrawKey },
      select: { amountPaise: true, referenceId: true },
    });
    if (prior) {
      if (prior.amountPaise !== amountPaise) {
        throw new WalletError(409, "Idempotency key was already used for a different transfer");
      }
      return {
        transferred: true,
        wallets: {
          withdraw: { balancePaise: withdrawBalancePaise },
          main: { balancePaise: mainBalancePaise },
        },
      };
    }

    const transferId = randomUUID().replaceAll("-", "").slice(0, 30);
    await changeWalletBalance(transaction, withdraw.id, WalletDirection.DEBIT, amountPaise);
    await changeWalletBalance(transaction, main.id, WalletDirection.CREDIT, amountPaise);
    await writeWalletEntry(transaction, {
      walletId: withdraw.id,
      direction: WalletDirection.DEBIT,
      amountPaise,
      type: "TRANSFER_TO_MAIN",
      referenceType: "wallet_transfer",
      referenceId: transferId,
      idempotencyKey: withdrawKey,
    });
    await writeWalletEntry(transaction, {
      walletId: main.id,
      direction: WalletDirection.CREDIT,
      amountPaise,
      type: "TRANSFER_FROM_WITHDRAW",
      referenceType: "wallet_transfer",
      referenceId: transferId,
      idempotencyKey: `transfer:${userId}:${key}:main`,
    });
    return {
      transferred: true,
      wallets: {
        withdraw: { balancePaise: withdrawBalancePaise - amountPaise },
        main: { balancePaise: mainBalancePaise + amountPaise },
      },
    };
  });
}

export async function requestWithdrawal(userId: string, amountPaise: number, key: string) {
  validateTransferOrWithdrawalAmount(amountPaise);
  return withTransaction(prisma, async (transaction) => {
    const kyc = await transaction.kycProfile.findUnique({
      where: { userId },
      select: {
        panCiphertext: true,
        bankDataCiphertext: true,
        encryptionKeyVersion: true,
      },
    });
    if (!kyc) throw new WalletError(400, "Save bank and UPI details before requesting withdrawal");
    let details;
    try {
      details = decryptKycDetails(kyc);
    } catch {
      throw new WalletError(400, "Save valid bank and UPI details before requesting withdrawal");
    }
    if (
      !details.accountHolderName ||
      !details.accountNumber ||
      !details.ifsc ||
      (!details.upiNumber && !details.upiId)
    ) {
      throw new WalletError(400, "Bank and UPI details are required for withdrawal");
    }
    const deductionPaise = percentagePaise(amountPaise, withdrawalDeductionPercent());
    const netPaise = amountPaise - deductionPaise;
    const wallet = await ensureWallet(transaction, userId, WalletType.WITHDRAW);
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM wallets WHERE id = ${wallet.id} FOR UPDATE`,
    );
    const idempotencyKey = `withdrawal:${userId}:${key}`;
    const prior = await transaction.withdrawalRequest.findUnique({
      where: { idempotencyKey },
    });
    if (prior) {
      if (prior.amountPaise !== amountPaise) {
        throw new WalletError(409, "Idempotency key was already used for a different request");
      }
      return prior;
    }

    await changeWalletBalance(transaction, wallet.id, WalletDirection.DEBIT, amountPaise);
    const request = await transaction.withdrawalRequest.create({
      data: {
        userId,
        amountPaise,
        deductionPaise,
        netPaise,
        holderName: details.accountHolderName,
        bankName: "",
        accountNumber: details.accountNumber,
        ifsc: details.ifsc,
        upiNumber: details.upiNumber || null,
        upiId: details.upiId || null,
        idempotencyKey,
      },
    });
    await writeWalletEntry(transaction, {
      walletId: wallet.id,
      direction: WalletDirection.DEBIT,
      amountPaise,
      type: "WITHDRAWAL_REQUEST",
      referenceType: "withdrawal_request",
      referenceId: request.id,
      idempotencyKey,
    });
    return request;
  });
}

export async function listAdminWithdrawals() {
  return prisma.withdrawalRequest.findMany({
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    include: {
      user: { select: { userId: true, fullName: true, mobile: true } },
    },
  });
}

export async function acceptWithdrawal(
  withdrawalId: string,
  adminId: string,
  input: { paymentMode: "Bank" | "UPI Number" | "UPI ID"; adjustPaise?: number; remarks?: string },
) {
  if (!["Bank", "UPI Number", "UPI ID"].includes(input.paymentMode)) {
    throw new WalletError(400, "Invalid payment mode");
  }
  const adjustPaise = input.adjustPaise ?? 0;
  if (!Number.isSafeInteger(adjustPaise) || adjustPaise < 0) {
    throw new WalletError(400, "Adjustment cannot be negative");
  }
  if (adjustPaise > 0 && !input.remarks?.trim()) {
    throw new WalletError(400, "Adjustment remarks are required");
  }
  return withTransaction(prisma, async (transaction) => {
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM withdrawal_requests WHERE id = ${withdrawalId} FOR UPDATE`,
    );
    const withdrawal = await transaction.withdrawalRequest.findUnique({
      where: { id: withdrawalId },
    });
    if (!withdrawal) throw new WalletError(404, "Withdrawal request not found");
    if (withdrawal.status !== "requested") {
      throw new WalletError(409, "This withdrawal has already been processed");
    }
    const baseNet = withdrawal.netPaise || withdrawal.amountPaise - percentagePaise(withdrawal.amountPaise, withdrawalDeductionPercent());
    if (adjustPaise > baseNet) {
      throw new WalletError(400, "Adjustment cannot be above the net amount");
    }
    const updated = await transaction.withdrawalRequest.update({
      where: { id: withdrawal.id },
      data: {
        status: "paid",
        paymentMode: input.paymentMode,
        adjustPaise,
        adjustRemarks: adjustPaise > 0 ? input.remarks!.trim() : null,
        netPaise: baseNet - adjustPaise,
        acceptedAt: new Date(),
        remarks: input.remarks?.trim() || null,
        reviewedByAdminId: adminId,
      },
    });
    await transaction.auditLog.create({
      data: {
        actorAdminId: adminId,
        action: "WITHDRAWAL_ACCEPTED",
        entityType: "withdrawal_request",
        entityId: withdrawal.id,
        metadata: {
          paymentMode: input.paymentMode,
          requestedPaise: withdrawal.amountPaise,
          deductionPaise: withdrawal.deductionPaise,
          adjustPaise,
          netPaise: baseNet - adjustPaise,
        },
      },
    });
    return updated;
  });
}

export async function declineWithdrawal(withdrawalId: string, adminId: string, remarks: string) {
  if (!remarks.trim()) throw new WalletError(400, "Decline remarks are required");
  return withTransaction(prisma, async (transaction) => {
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM withdrawal_requests WHERE id = ${withdrawalId} FOR UPDATE`,
    );
    const withdrawal = await transaction.withdrawalRequest.findUnique({
      where: { id: withdrawalId },
    });
    if (!withdrawal) throw new WalletError(404, "Withdrawal request not found");
    if (withdrawal.status !== "requested") {
      throw new WalletError(409, "This withdrawal has already been processed");
    }
    const wallet = await ensureWallet(transaction, withdrawal.userId, WalletType.WITHDRAW);
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM wallets WHERE id = ${wallet.id} FOR UPDATE`,
    );
    await changeWalletBalance(transaction, wallet.id, WalletDirection.CREDIT, withdrawal.amountPaise);
    await writeWalletEntry(transaction, {
      walletId: wallet.id,
      direction: WalletDirection.CREDIT,
      amountPaise: withdrawal.amountPaise,
      type: "WITHDRAWAL_DECLINED_RETURN",
      referenceType: "withdrawal_request",
      referenceId: withdrawal.id,
      idempotencyKey: `withdrawal-decline-return:${withdrawal.id}`,
    });
    const updated = await transaction.withdrawalRequest.update({
      where: { id: withdrawal.id },
      data: {
        status: "declined",
        declinedAt: new Date(),
        remarks: remarks.trim(),
        reviewedByAdminId: adminId,
      },
    });
    await transaction.auditLog.create({
      data: {
        actorAdminId: adminId,
        action: "WITHDRAWAL_DECLINED",
        entityType: "withdrawal_request",
        entityId: withdrawal.id,
        metadata: { remarks: remarks.trim(), returnedPaise: withdrawal.amountPaise },
      },
    });
    return updated;
  });
}

export async function getAdminDashboard() {
  const [
    memberCounts,
    tierCounts,
    approvedTopUps,
    paidWithdrawals,
    pendingWithdrawals,
    washout,
    mainBalances,
    withdrawBalances,
    refunds,
    fees,
  ] = await Promise.all([
    prisma.user.groupBy({ by: ["status"], _count: { id: true } }),
    prisma.user.groupBy({ by: ["level"], _count: { id: true } }),
    prisma.qrTopUp.aggregate({ where: { status: QrTopUpStatus.APPROVED }, _sum: { amountPaise: true } }),
    prisma.withdrawalRequest.aggregate({ where: { status: "paid" }, _sum: { netPaise: true } }),
    prisma.withdrawalRequest.aggregate({ where: { status: "requested" }, _sum: { amountPaise: true } }),
    prisma.ledgerEntry.aggregate({ where: { status: LedgerEntryStatus.WASHED_OUT }, _sum: { amountPaise: true } }),
    prisma.wallet.aggregate({ where: { type: WalletType.MAIN }, _sum: { balancePaise: true } }),
    prisma.wallet.aggregate({ where: { type: WalletType.WITHDRAW }, _sum: { balancePaise: true } }),
    prisma.ledgerEntry.aggregate({ where: { type: "PACKAGE_REFUND" }, _sum: { amountPaise: true } }),
    prisma.ledgerEntry.aggregate({ where: { feePaise: { gt: 0 } }, _sum: { feePaise: true } }),
  ]);
  const total = memberCounts.reduce((sum, row) => sum + row._count.id, 0);
  const active = memberCounts.find((row) => row.status === UserStatus.ACTIVE)?._count.id ?? 0;
  const inactive = memberCounts.find((row) => row.status === UserStatus.INACTIVE)?._count.id ?? 0;
  const tierCount = (level: number) => tierCounts.find((row) => row.level === level)?._count.id ?? 0;
  const approvedTopUpPaise = approvedTopUps._sum.amountPaise ?? 0;
  const adminActivationPaise = await prisma.order.aggregate({
    where: { status: "paid", payerId: null },
    _sum: { pricePaise: true },
  });
  const inwardPaise = approvedTopUpPaise + (adminActivationPaise._sum.pricePaise ?? 0);
  const paidWithdrawalPaise = paidWithdrawals._sum.netPaise ?? 0;
  return {
    members: { total, active, inactive },
    tiers: { tier1: tierCount(1), tier2: tierCount(2), tier3: tierCount(3), tier4: tierCount(4) },
    money: {
      inwardPaise,
      paidWithdrawalPaise,
      pendingWithdrawalPaise: pendingWithdrawals._sum.amountPaise ?? 0,
      balancePaise: inwardPaise - paidWithdrawalPaise,
      washoutPaise: washout._sum.amountPaise ?? 0,
      mainBalancePaise: mainBalances._sum.balancePaise ?? 0,
      withdrawBalancePaise: withdrawBalances._sum.balancePaise ?? 0,
      refundsCreditedPaise: refunds._sum.amountPaise ?? 0,
      bonusFeeCollectedPaise: fees._sum.feePaise ?? 0,
      withdrawalDeductionPaise: await prisma.withdrawalRequest.aggregate({
        where: { status: "paid" },
        _sum: { deductionPaise: true },
      }).then((value) => value._sum.deductionPaise ?? 0),
    },
  };
}

export async function adminActivatePackage(
  adminId: string,
  recipientUserId: string,
  paymentReference: string,
  remarks: string,
  password: string,
  idempotencyToken: string,
) {
  const admin = await prisma.admin.findUnique({
    where: { id: adminId },
    select: { passwordHash: true },
  });
  if (!admin || !(await argon2.verify(admin.passwordHash, password))) {
    throw new WalletError(401, "Admin password confirmation failed");
  }
  if (!/^[A-Za-z0-9]{12,22}$/.test(paymentReference.trim())) {
    throw new WalletError(400, "Payment reference must contain 12 to 22 letters or digits");
  }
  if (!remarks.trim()) throw new WalletError(400, "Remarks are required");
  const activationKey = `admin-activation:${idempotencyToken}`;
  const activation = await withTransaction(prisma, async (transaction) => {
    const recipient = await transaction.user.findUnique({
      where: { userId: recipientUserId },
      select: { id: true, userId: true, fullName: true, level: true, sponsorId: true },
    });
    if (!recipient) throw new WalletError(404, "Member not found");
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM users WHERE id = ${recipient.id} FOR UPDATE`,
    );
    const locked = await transaction.user.findUnique({
      where: { id: recipient.id },
      select: { id: true, userId: true, fullName: true, level: true, sponsorId: true },
    });
    if (!locked) throw new WalletError(404, "Member not found");
    const openRefund = await transaction.refund.findFirst({
      where: { openUserId: locked.id, status: "requested" },
      select: { id: true },
    });
    if (openRefund) throw new WalletError(409, "A package refund request is pending for this member");

    const prior = await transaction.order.findUnique({
      where: { activationKey },
      select: { id: true, userId: true, package: { select: { level: true, name: true } }, pricePaise: true },
    });
    if (prior) {
      if (prior.userId !== locked.id) {
        throw new WalletError(409, "Idempotency key was already used for a different activation");
      }
      return {
        orderId: prior.id,
        recipientUserId: locked.userId,
        package: prior.package,
        pricePaise: prior.pricePaise,
        replayed: true,
      };
    }
    const nextPackage = await transaction.package.findUnique({
      where: { level: locked.level + 1 },
    });
    if (!nextPackage) throw new WalletError(409, "This member has no further package to activate");

    const now = new Date();
    const starterRefund = nextPackage.level === 1;
    const orderId = randomUUID().replaceAll("-", "").slice(0, 30);
    const order = await transaction.order.create({
      data: {
        id: orderId,
        userId: locked.id,
        packageId: nextPackage.id,
        pricePaise: nextPackage.pricePaise,
        refundFeePaise: starterRefund ? nextPackage.refundFeePaise : 0,
        gstRate: nextPackage.gstRate,
        status: "paid",
        activationKey,
        activatedAt: now,
        refundEligibleUntil: starterRefund ? new Date(now.getTime() + 24 * 60 * 60 * 1000) : null,
        refundClosedAt: starterRefund ? null : now,
      },
    });
    await transaction.payment.create({
      data: {
        orderId: order.id,
        gateway: "admin_manual",
        gatewayReference: paymentReference.trim(),
        amountPaise: nextPackage.pricePaise,
        status: "captured",
        capturedAt: now,
      },
    });
    if (locked.level > 0) {
      const previousOrders = await transaction.order.findMany({
        where: { userId: locked.id, refundClosedAt: null },
        select: { id: true },
        orderBy: { activatedAt: "asc" },
      });
      for (const previous of previousOrders) {
        await transaction.order.update({ where: { id: previous.id }, data: { refundClosedAt: now } });
        await releasePendingBonusesForOrder(transaction, previous.id);
      }
    }
    await transaction.user.update({
      where: { id: locked.id },
      data: { level: nextPackage.level, status: UserStatus.ACTIVE },
    });
    await awardActivationBonus(transaction, { recipientSponsorId: locked.sponsorId, orderId: order.id });
    if (!starterRefund) {
      await releasePendingBonusesForOrder(transaction, order.id, { releaseImmediately: true });
    }
    await transaction.job.create({
      data: {
        type: "invoice.generate",
        payload: { orderId: order.id, recipientId: locked.id, paymentReference: paymentReference.trim() },
        uniqueKey: `invoice:generate:${order.id}`,
      },
    });
    await transaction.auditLog.create({
      data: {
        actorAdminId: adminId,
        action: "MEMBER_ACTIVATED",
        entityType: "order",
        entityId: order.id,
        metadata: { recipientUserId: locked.userId, paymentReference: paymentReference.trim(), remarks: remarks.trim() },
      },
    });
    return {
      orderId: order.id,
      recipientUserId: locked.userId,
      package: { level: nextPackage.level, name: nextPackage.name },
      pricePaise: nextPackage.pricePaise,
      replayed: false,
    };
  });
  await processMatrixPlacements();
  return activation;
}

export async function findActivationTarget(userId: string) {
  const target = await prisma.user.findUnique({
    where: { userId },
    select: { id: true, userId: true, fullName: true, level: true, status: true },
  });
  if (!target) throw new WalletError(404, "Member not found");
  const nextPackage = await prisma.package.findUnique({
    where: { level: target.level + 1 },
    select: {
      level: true,
      name: true,
      pricePaise: true,
      refundFeePaise: true,
      gstRate: true,
    },
  });
  if (!nextPackage) throw new WalletError(409, "This member has no further package to activate");
  return {
    userId: target.userId,
    fullName: target.fullName,
    currentLevel: target.level,
    status: target.status,
    nextPackage: { ...nextPackage, gstRate: Number(nextPackage.gstRate) },
  };
}

export async function activatePackage(
  payerId: string,
  recipientUserId: string,
  idempotencyToken: string,
) {
  const activationKey = `activation:${payerId}:${idempotencyToken}`;
  const activation = await withTransaction(prisma, async (transaction) => {
    const recipient = await transaction.user.findUnique({
      where: { userId: recipientUserId },
      select: { id: true, userId: true, level: true, sponsorId: true },
    });
    if (!recipient) throw new WalletError(404, "Member not found");
    const mainWallet = await ensureWallet(transaction, payerId, WalletType.MAIN);

    const userIds = [...new Set([payerId, recipient.id])].sort();
    const lockedUsers = await transaction.$queryRaw<
      Array<{ id: string; userId: string; level: number; sponsorId: string | null }>
    >(
      Prisma.sql`SELECT id, user_id AS userId, level, sponsor_id AS sponsorId FROM users WHERE id IN (${Prisma.join(userIds)}) ORDER BY id FOR UPDATE`,
    );
    await lockRows(
      transaction,
      Prisma.sql`SELECT id FROM wallets WHERE id = ${mainWallet.id} FOR UPDATE`,
    );

    const lockedRecipient = lockedUsers.find((user) => user.id === recipient.id);
    if (!lockedRecipient) throw new WalletError(404, "Member not found");
    const openRefund = await transaction.refund.findFirst({
      where: { openUserId: lockedRecipient.id, status: "requested" },
      select: { id: true },
    });
    if (openRefund) {
      throw new WalletError(409, "A package refund request is pending for this member");
    }
    const previousActivation = await transaction.$queryRaw<
      Array<{
        id: string;
        userId: string;
        payerId: string | null;
        level: number;
        name: string;
        pricePaise: number | bigint;
      }>
    >(
      Prisma.sql`SELECT o.id, o.user_id AS userId, o.payer_id AS payerId, p.level, p.name, o.price_paise AS pricePaise FROM orders o JOIN packages p ON p.id = o.package_id WHERE o.activation_key = ${activationKey} FOR UPDATE`,
    );
    if (previousActivation[0]) {
      const previous = previousActivation[0];
      if (previous.userId !== recipient.id || previous.payerId !== payerId) {
        throw new WalletError(409, "Idempotency key was already used for a different activation");
      }
      return {
        orderId: previous.id,
        recipientUserId: recipient.userId,
        package: { level: previous.level, name: previous.name },
        pricePaise: Number(previous.pricePaise),
        replayed: true,
      };
    }

    const nextPackage = await transaction.package.findUnique({
      where: { level: lockedRecipient.level + 1 },
    });
    if (!nextPackage) throw new WalletError(409, "This member has no further package to activate");

    const orderId = randomUUID().replaceAll("-", "").slice(0, 30);
    const now = new Date();
    const starterRefund = nextPackage.level === 1;
    const refundEligibleUntil = starterRefund
      ? new Date(now.getTime() + 24 * 60 * 60 * 1000)
      : null;
    await changeWalletBalance(
      transaction,
      mainWallet.id,
      WalletDirection.DEBIT,
      nextPackage.pricePaise,
    );
    const order = await transaction.order.create({
      data: {
        id: orderId,
        userId: lockedRecipient.id,
        payerId,
        packageId: nextPackage.id,
        pricePaise: nextPackage.pricePaise,
        refundFeePaise: starterRefund ? nextPackage.refundFeePaise : 0,
        gstRate: nextPackage.gstRate,
        status: "paid",
        activationKey,
        activatedAt: now,
        refundEligibleUntil,
        refundClosedAt: starterRefund ? null : now,
        createdAt: now,
      },
    });

    await writeWalletEntry(transaction, {
      walletId: mainWallet.id,
      direction: WalletDirection.DEBIT,
      amountPaise: nextPackage.pricePaise,
      type: "PACKAGE_PURCHASE",
      referenceType: "order",
      referenceId: order.id,
      idempotencyKey: `package-purchase:${order.id}`,
    });
    if (lockedRecipient.level > 0) {
      const previousOrders = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT o.id
        FROM orders o
        INNER JOIN packages p ON p.id = o.package_id
        WHERE o.user_id = ${lockedRecipient.id}
          AND p.level = ${lockedRecipient.level}
          AND o.refund_closed_at IS NULL
        ORDER BY o.id FOR UPDATE
      `;
      for (const previousOrder of previousOrders) {
        const closed = await transaction.order.updateMany({
          where: { id: previousOrder.id, refundClosedAt: null },
          data: { refundClosedAt: now },
        });
        if (closed.count === 1) {
          await releasePendingBonusesForOrder(transaction, previousOrder.id);
        }
      }
    }
    await transaction.user.update({
      where: { id: lockedRecipient.id },
      data: { level: nextPackage.level, status: UserStatus.ACTIVE },
    });

    await awardActivationBonus(transaction, {
      recipientSponsorId: lockedRecipient.sponsorId,
      orderId: order.id,
    });
    if (!starterRefund) {
      await releasePendingBonusesForOrder(transaction, order.id, { releaseImmediately: true });
    }
    await transaction.job.create({
      data: {
        type: "invoice.generate",
        payload: {
          orderId: order.id,
          payerId,
          recipientId: lockedRecipient.id,
        },
        uniqueKey: `invoice:generate:${order.id}`,
      },
    });

    return {
      orderId: order.id,
      recipientUserId: lockedRecipient.userId,
      package: { level: nextPackage.level, name: nextPackage.name },
      pricePaise: nextPackage.pricePaise,
      replayed: false,
    };
  });
  await processMatrixPlacements();
  return activation;
}
