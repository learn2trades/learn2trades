import argon2 from "argon2";
import { Prisma, UserStatus } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { withTransaction } from "../lib/transaction.js";

export class AdminReportError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function formulaSafeCsv(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

export function csvEscape(value: unknown) {
  const text = formulaSafeCsv(value).replace(/"/g, '""');
  return `"${text}"`;
}

function pagination(query: { page?: unknown; pageSize?: unknown }) {
  const page = Math.max(1, Number(query.page ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20) || 20));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

function searchFilter(search: string, fields: string[]) {
  if (!search) return undefined;
  return { OR: fields.map((field) => ({ [field]: { contains: search } })) } as Prisma.UserWhereInput;
}

export async function listAdminMembers(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = pagination(query);
  const search = String(query.search ?? "").trim();
  const where = searchFilter(search, ["fullName", "userId", "email", "mobile"]) as Prisma.UserWhereInput | undefined;
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        sponsor: { select: { userId: true, fullName: true } },
        referrals: { select: { level: true } },
        orders: {
          where: { activatedAt: { not: null } },
          orderBy: [{ activatedAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { activatedAt: true, package: { select: { level: true, name: true } } },
        },
      },
    }),
    prisma.user.count({ where }),
  ]);
  const rows = users.map((user, index) => {
    const direct = [1, 2, 3, 4].map((level) =>
      user.referrals.filter((referral) => referral.level === level).length,
    );
    return {
      serial: skip + index + 1,
      status: user.blockedAt ? "BLOCKED" : user.status,
      package: user.orders[0]?.package ?? null,
      name: user.fullName,
      userId: user.userId,
      sponsorName: user.sponsor?.fullName ?? "",
      sponsorId: user.sponsor?.userId ?? "",
      mobile: user.mobile ?? "",
      email: user.email,
      directStarter: direct[0],
      directIntern: direct[1],
      directExplorer: direct[2],
      directMastery: direct[3],
      signUpDate: user.createdAt,
      activationDate: user.orders[0]?.activatedAt ?? null,
      id: user.id,
    };
  });
  return { rows, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function updateAdminMember(
  adminId: string,
  userId: string,
  input: { fullName?: string; mobile?: string | null; email?: string; passwordReset?: boolean },
) {
  return withTransaction(prisma, async (transaction) => {
    const member = await transaction.user.findUnique({ where: { id: userId } });
    if (!member) throw new AdminReportError(404, "Member not found");
    const data: Prisma.UserUpdateInput = {};
    if (input.fullName !== undefined) data.fullName = input.fullName.trim();
    if (input.mobile !== undefined) data.mobile = input.mobile?.trim() || null;
    if (input.email !== undefined) data.email = input.email.trim();
    if (input.passwordReset) data.mustChangePassword = true;
    const updated = await transaction.user.update({ where: { id: member.id }, data });
    await transaction.session.updateMany({
      where: { userId: member.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await transaction.auditLog.create({
      data: {
        actorAdminId: adminId,
        action: "MEMBER_UPDATED",
        entityType: "user",
        entityId: member.id,
        metadata: { fields: Object.keys(input), passwordReset: !!input.passwordReset },
      },
    });
    return updated;
  });
}

export async function setAdminMemberBlocked(adminId: string, userId: string, blocked: boolean) {
  if (userId === "LT0000001") throw new AdminReportError(409, "The root member cannot be blocked");
  return withTransaction(prisma, async (transaction) => {
    const member = await transaction.user.findUnique({ where: { id: userId } });
    if (!member) throw new AdminReportError(404, "Member not found");
    if (member.userId === "LT0000001") throw new AdminReportError(409, "The root member cannot be blocked");
    await transaction.user.update({
      where: { id: member.id },
      data: { blockedAt: blocked ? new Date() : null },
    });
    await transaction.session.updateMany({
      where: { userId: member.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await transaction.auditLog.create({
      data: {
        actorAdminId: adminId,
        action: blocked ? "MEMBER_BLOCKED" : "MEMBER_UNBLOCKED",
        entityType: "user",
        entityId: member.id,
      },
    });
  });
}

export async function listAdminPackages() {
  return prisma.package.findMany({
    orderBy: { level: "asc" },
    select: {
      id: true,
      level: true,
      name: true,
      pricePaise: true,
      refundFeePaise: true,
      gstRate: true,
      hsnSacCode: true,
    },
  });
}

export async function updateAdminPackage(adminId: string, packageId: string, input: {
  name: string;
  pricePaise: number;
  refundFeePaise: number;
  gstRate: number;
  hsnSacCode: string;
}) {
  if (!Number.isSafeInteger(input.pricePaise) || input.pricePaise < 1) throw new AdminReportError(400, "Invalid package price");
  if (!Number.isSafeInteger(input.refundFeePaise) || input.refundFeePaise < 0) throw new AdminReportError(400, "Invalid refund fee");
  if (!Number.isFinite(input.gstRate) || input.gstRate < 0 || input.gstRate > 100) throw new AdminReportError(400, "Invalid GST rate");
  if (!input.hsnSacCode.trim()) throw new AdminReportError(400, "HSN/SAC is required");
  return withTransaction(prisma, async (transaction) => {
    const existing = await transaction.package.findUnique({ where: { id: packageId } });
    if (!existing) throw new AdminReportError(404, "Package not found");
    const updated = await transaction.package.update({
      where: { id: existing.id },
      data: {
        name: input.name.trim(),
        pricePaise: input.pricePaise,
        refundFeePaise: existing.level === 1 ? input.refundFeePaise : 0,
        gstRate: input.gstRate,
        hsnSacCode: input.hsnSacCode.trim(),
      },
    });
    await transaction.auditLog.create({
      data: {
        actorAdminId: adminId,
        action: "PACKAGE_SETTINGS_UPDATED",
        entityType: "package",
        entityId: existing.id,
        metadata: { level: existing.level, pricePaise: input.pricePaise, gstRate: input.gstRate, hsnSacCode: input.hsnSacCode.trim() },
      },
    });
    return updated;
  });
}

function reportPagination(query: { page?: unknown; pageSize?: unknown }) {
  const page = Math.max(1, Number(query.page ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20) || 20));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

function paginateResult<T>(rows: T[], total: number, page: number, pageSize: number) {
  return { rows, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function listMemberIncome(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.UserWhereInput = {
    status: UserStatus.ACTIVE,
    ...(search
      ? { OR: [{ fullName: { contains: search } }, { userId: { contains: search } }, { mobile: { contains: search } }] }
      : {}),
  };
  const [users, total, paidWithdrawals, transfers] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: [{ fullName: "asc" }, { userId: "asc" }],
      select: {
        id: true,
        fullName: true,
        userId: true,
        wallets: { select: { id: true, type: true, balancePaise: true, transactions: { select: { type: true, amountPaise: true, direction: true } } } },
        ledgerEntries: { select: { type: true, grossPaise: true, feePaise: true, netPaise: true, amountPaise: true, status: true } },
      },
    }),
    prisma.user.count({ where }),
    prisma.withdrawalRequest.groupBy({
      by: ["userId"],
      where: { status: "paid" },
      _sum: { netPaise: true },
    }),
    prisma.walletTransaction.findMany({
      where: { type: "TRANSFER_TO_MAIN" },
      select: { walletId: true, amountPaise: true },
    }),
  ]);
  const rows = users.map((user, index) => {
    const incomeByType: Record<string, number> = {};
    let gross = 0;
    let fee = 0;
    let net = 0;
    for (const entry of user.ledgerEntries) {
      if (!["STARTER", "INTERN", "EXPLORER", "MASTERY"].includes(entry.type)) continue;
      const grossPaise = entry.grossPaise || entry.amountPaise;
      const feePaise = entry.status === "WASHED_OUT" || entry.status === "CANCELLED" ? 0 : entry.feePaise;
      const netPaise = entry.status === "WASHED_OUT" || entry.status === "CANCELLED"
        ? 0
        : entry.netPaise || grossPaise - feePaise;
      incomeByType[entry.type] = (incomeByType[entry.type] ?? 0) + grossPaise;
      gross += grossPaise;
      fee += feePaise;
      net += netPaise;
    }
    const main = user.wallets.find((wallet) => wallet.type === "MAIN")?.balancePaise ?? 0;
    const withdraw = user.wallets.find((wallet) => wallet.type === "WITHDRAW")?.balancePaise ?? 0;
    const paid = paidWithdrawals.find((row) => row.userId === user.id)?._sum.netPaise ?? 0;
    const withdrawWallet = user.wallets.find((wallet) => wallet.type === "WITHDRAW");
    const transferred = withdrawWallet
      ? transfers
          .filter((row) => row.walletId === withdrawWallet.id)
          .reduce((sum, row) => sum + row.amountPaise, 0)
      : 0;
    return {
      serial: skip + index + 1,
      id: user.id,
      name: user.fullName,
      userId: user.userId,
      starter: incomeByType.STARTER ?? 0,
      intern: incomeByType.INTERN ?? 0,
      explorer: incomeByType.EXPLORER ?? 0,
      mastery: incomeByType.MASTERY ?? 0,
      builder: 0,
      booster: 0,
      leader: 0,
      legacy: 0,
      grossIncomePaise: gross,
      feePaise: fee,
      netIncomePaise: net,
      mainBalancePaise: main,
      withdrawBalancePaise: withdraw,
      paidWithdrawalsPaise: paid,
      transfersPaise: transferred,
    };
  });
  return paginateResult(rows, total, page, pageSize);
}

export async function listAdminLedger(walletType: "MAIN" | "WITHDRAW", query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.WalletTransactionWhereInput = {
    wallet: {
      type: walletType,
      ...(search
        ? { user: { OR: [{ fullName: { contains: search } }, { userId: { contains: search } }] } }
        : {}),
    },
  };
  const [transactions, total] = await Promise.all([
    prisma.walletTransaction.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      include: { wallet: { include: { user: { select: { fullName: true, userId: true } } } } },
    }),
    prisma.walletTransaction.count({ where }),
  ]);
  const rows = transactions.map((transaction, index) => ({
    serial: skip + index + 1,
    date: transaction.createdAt,
    name: transaction.wallet.user.fullName,
    userId: transaction.wallet.user.userId,
    direction: transaction.direction,
    amountPaise: transaction.amountPaise,
    type: transaction.type,
    referenceType: transaction.referenceType,
    referenceId: transaction.referenceId,
  }));
  return paginateResult(rows, total, page, pageSize);
}

export async function listDepositHistory(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.QrTopUpWhereInput = search
    ? { OR: [{ utr: { contains: search } }, { user: { fullName: { contains: search } } }, { user: { userId: { contains: search } } }] }
    : {};
  const [topUps, total] = await Promise.all([
    prisma.qrTopUp.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      include: { user: { select: { fullName: true, userId: true } } },
    }),
    prisma.qrTopUp.count({ where }),
  ]);
  const rows = topUps.map((topUp, index) => ({
    serial: skip + index + 1,
    name: topUp.user.fullName,
    userId: topUp.user.userId,
    requested: topUp.createdAt,
    amountPaise: topUp.amountPaise,
    utr: topUp.utr,
    screenshotUrl: `/admin/wallets/qr-top-ups/${topUp.id}/screenshot`,
    remarks: topUp.reviewReason ?? topUp.rejectionReason ?? "",
    status: topUp.status,
    processed: topUp.reviewedAt,
  }));
  return paginateResult(rows, total, page, pageSize);
}

export async function listWithdrawalHistory(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.WithdrawalRequestWhereInput = search
    ? { OR: [{ user: { fullName: { contains: search } } }, { user: { userId: { contains: search } } }, { holderName: { contains: search } }] }
    : {};
  const [withdrawals, total] = await Promise.all([
    prisma.withdrawalRequest.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      include: { user: { select: { fullName: true, userId: true, mobile: true } } },
    }),
    prisma.withdrawalRequest.count({ where }),
  ]);
  const rows = withdrawals.map((withdrawal, index) => ({
    serial: skip + index + 1,
    name: withdrawal.user.fullName,
    userId: withdrawal.user.userId,
    requested: withdrawal.createdAt,
    amountPaise: withdrawal.amountPaise,
    deductionPaise: withdrawal.deductionPaise,
    adjustPaise: withdrawal.adjustPaise,
    netPaise: withdrawal.netPaise,
    mode: withdrawal.paymentMode,
    screenshotUrl: withdrawal.screenshotKey ? `/admin/wallets/withdrawals/${withdrawal.id}/screenshot` : null,
    remarks: withdrawal.remarks ?? withdrawal.adjustRemarks ?? "",
    status: withdrawal.status,
    processed: withdrawal.acceptedAt ?? withdrawal.declinedAt,
  }));
  return paginateResult(rows, total, page, pageSize);
}

export async function listTransferHistory(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.WalletTransactionWhereInput = {
    type: "TRANSFER_TO_MAIN",
    ...(search
      ? { wallet: { user: { OR: [{ fullName: { contains: search } }, { userId: { contains: search } }] } } }
      : {}),
  };
  const [transactions, total] = await Promise.all([
    prisma.walletTransaction.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      include: { wallet: { include: { user: { select: { fullName: true, userId: true } } } } },
    }),
    prisma.walletTransaction.count({ where }),
  ]);
  return paginateResult(transactions.map((transaction, index) => ({
    serial: skip + index + 1,
    name: transaction.wallet.user.fullName,
    userId: transaction.wallet.user.userId,
    date: transaction.createdAt,
    amountPaise: transaction.amountPaise,
  })), total, page, pageSize);
}

export async function listUpgradeHistory(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.OrderWhereInput = {
    status: "paid",
    activatedAt: { not: null },
    package: { level: { gt: 1 } },
    ...(search
      ? { OR: [{ user: { fullName: { contains: search } } }, { user: { userId: { contains: search } } }] }
      : {}),
  };
  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: [{ activatedAt: "desc" }, { id: "desc" }],
      include: {
        user: { select: { fullName: true, userId: true } },
        payer: { select: { fullName: true, userId: true } },
        package: { select: { level: true, name: true } },
      },
    }),
    prisma.order.count({ where }),
  ]);
  return paginateResult(orders.map((order, index) => ({
    serial: skip + index + 1,
    name: order.user.fullName,
    userId: order.user.userId,
    package: order.package,
    date: order.activatedAt,
    activatedByName: order.payer?.fullName ?? "",
    activatedById: order.payer?.userId ?? "",
  })), total, page, pageSize);
}

export async function listRefundHistory(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.RefundWhereInput = search
    ? { OR: [
        { openMember: { fullName: { contains: search } } },
        { openMember: { userId: { contains: search } } },
      ] }
    : {};
  const [refunds, total] = await Promise.all([
    prisma.refund.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      include: {
        openMember: { include: { sponsor: { select: { fullName: true, userId: true } } } },
        order: { select: { activatedAt: true } },
      },
    }),
    prisma.refund.count({ where }),
  ]);
  return paginateResult(refunds.map((refund, index) => ({
    serial: skip + index + 1,
    name: refund.openMember?.fullName ?? "",
    userId: refund.openMember?.userId ?? "",
    sponsorName: refund.openMember?.sponsor?.fullName ?? "",
    sponsorId: refund.openMember?.sponsor?.userId ?? "",
    activated: refund.order.activatedAt,
    requested: refund.createdAt,
    status: refund.status,
  })), total, page, pageSize);
}

export async function listWashoutHistory(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.LedgerEntryWhereInput = {
    status: "WASHED_OUT",
    ...(search
      ? { beneficiary: { OR: [{ fullName: { contains: search } }, { userId: { contains: search } }] } }
      : {}),
  };
  const [entries, total] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      include: { beneficiary: { select: { fullName: true, userId: true } } },
    }),
    prisma.ledgerEntry.count({ where }),
  ]);
  return paginateResult(entries.map((entry, index) => ({
    serial: skip + index + 1,
    date: entry.createdAt,
    name: entry.beneficiary.fullName,
    userId: entry.beneficiary.userId,
    type: entry.type,
    amountPaise: entry.amountPaise,
    status: entry.status,
  })), total, page, pageSize);
}

export async function listAuditLog(query: { search?: string; page?: unknown; pageSize?: unknown }) {
  const { page, pageSize, skip } = reportPagination(query);
  const search = String(query.search ?? "").trim();
  const where: Prisma.AuditLogWhereInput = search
    ? { OR: [{ action: { contains: search } }, { entityType: { contains: search } }, { entityId: { contains: search } }] }
    : {};
  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      include: {
        actorAdmin: { select: { name: true, loginId: true } },
        actorUser: { select: { fullName: true, userId: true } },
      },
    }),
    prisma.auditLog.count({ where }),
  ]);
  return paginateResult(logs.map((log, index) => ({
    serial: skip + index + 1,
    date: log.createdAt,
    actor: log.actorAdmin ? `${log.actorAdmin.name} (${log.actorAdmin.loginId})` : log.actorUser ? `${log.actorUser.fullName} (${log.actorUser.userId})` : "System",
    action: log.action,
    entityType: log.entityType,
    entityId: log.entityId,
    metadata: log.metadata,
  })), total, page, pageSize);
}
