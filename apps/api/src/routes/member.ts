import argon2 from "argon2";
import {
  LedgerEntryStatus,
  Prisma,
  UserStatus,
  WalletDirection,
  WalletType,
} from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import { requireCsrf } from "../middleware/csrf.js";
import { sendApiError } from "../middleware/error.js";
import {
  decryptKycDetails,
  encryptKycDetails,
  KycConfigurationError,
  maskKycDetails,
} from "../services/kyc.js";
import { REFERRAL_BONUS_TYPES } from "../services/wallet-bonus.js";

export const memberRouter = Router();

const teamQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
});

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1).max(512),
    password: z.string().min(8).max(512),
    confirmPassword: z.string().min(8).max(512),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match",
  });

const kycSchema = z.object({
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "Enter a valid PAN"),
  accountHolderName: z.string().trim().min(2).max(120),
  accountNumber: z.string().trim().regex(/^[0-9]{9,18}$/, "Enter a valid account number"),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Enter a valid IFSC code"),
  upiNumber: z.string().trim().regex(/^[0-9]{10,15}$/).optional().or(z.literal("")),
  upiId: z.string().trim().max(255).optional().or(z.literal("")),
});

type ReferralBonusType = (typeof REFERRAL_BONUS_TYPES)[number];
type ReferralBonusTypeTotals = {
  pendingPaise: number;
  releasedPaise: number;
  washedOutPaise: number;
  memberCount: number;
};

function getMemberId(request: AuthRequest, response: import("express").Response) {
  if (request.role !== "member" || !request.userId) {
    sendApiError(response, 403, "Member access required");
    return null;
  }
  return request.userId;
}

memberRouter.get("/bonuses", requireAuth, async (request, response, next) => {
  try {
    const memberId = getMemberId(request as AuthRequest, response);
    if (!memberId) return;

    const grouped = await prisma.ledgerEntry.groupBy({
      by: ["type", "status"],
      where: {
        beneficiaryId: memberId,
        type: { in: [...REFERRAL_BONUS_TYPES] },
      },
      _sum: { amountPaise: true },
    });
    const memberCounts = await prisma.$queryRaw<Array<{ type: string; memberCount: bigint }>>`
      SELECT le.type, COUNT(DISTINCT o.user_id) AS memberCount
        FROM ledger_entries le
        INNER JOIN orders o ON o.id = le.source_order_id
        WHERE le.beneficiary_id = ${memberId}
          AND le.type IN (${Prisma.join(REFERRAL_BONUS_TYPES)})
          AND le.status IN ('pending', 'available', 'washed_out')
        GROUP BY le.type`;
    const byType = Object.fromEntries(
      REFERRAL_BONUS_TYPES.map((type) => [
        type,
        { pendingPaise: 0, releasedPaise: 0, washedOutPaise: 0, memberCount: 0 },
      ]),
    ) as Record<ReferralBonusType, ReferralBonusTypeTotals>;
    const totals = { pendingPaise: 0, releasedPaise: 0, washedOutPaise: 0 };
    for (const row of memberCounts) {
      const target = byType[row.type as ReferralBonusType];
      if (target) target.memberCount = Number(row.memberCount);
    }

    for (const row of grouped) {
      const target = byType[row.type as ReferralBonusType];
      if (!target) continue;

      const amount = row._sum.amountPaise ?? 0;
      if (row.status === LedgerEntryStatus.PENDING) {
        target.pendingPaise += amount;
        totals.pendingPaise += amount;
      } else if (row.status === LedgerEntryStatus.AVAILABLE) {
        target.releasedPaise += amount;
        totals.releasedPaise += amount;
      } else if (row.status === LedgerEntryStatus.WASHED_OUT) {
        target.washedOutPaise += amount;
        totals.washedOutPaise += amount;
      } else {
        continue;
      }
    }

    const withdrawWallet = await prisma.wallet.findUnique({
      where: { userId_type: { userId: memberId, type: WalletType.WITHDRAW } },
      select: { id: true, balancePaise: true },
    });
    const walletTotals = withdrawWallet
      ? await prisma.walletTransaction.groupBy({
          by: ["direction"],
          where: { walletId: withdrawWallet.id },
          _sum: { amountPaise: true },
        })
      : [];
    const totalEarnedPaise =
      walletTotals.find((row) => row.direction === WalletDirection.CREDIT)?._sum.amountPaise ?? 0;
    const totalTakenPaise =
      walletTotals.find((row) => row.direction === WalletDirection.DEBIT)?._sum.amountPaise ?? 0;

    response.json({
      totals,
      byType,
      metrics: {
        totalEarnedPaise,
        totalTakenPaise,
        balancePaise: withdrawWallet?.balancePaise ?? 0,
      },
    });
  } catch (error) {
    next(error);
  }
});

memberRouter.get("/kyc", requireAuth, async (request, response, next) => {
  try {
    const memberId = getMemberId(request as AuthRequest, response);
    if (!memberId) return;
    const profile = await prisma.kycProfile.findUnique({
      where: { userId: memberId },
      select: {
        panCiphertext: true,
        bankDataCiphertext: true,
        encryptionKeyVersion: true,
        updatedAt: true,
      },
    });
    if (!profile) {
      response.json({ profile: null });
      return;
    }
    const details = decryptKycDetails(profile);
    response.json({ profile: maskKycDetails(details, profile.updatedAt) });
  } catch (error) {
    if (error instanceof KycConfigurationError) {
      sendApiError(response, 503, "KYC encryption is not configured");
      return;
    }
    next(error);
  }
});

memberRouter.put("/kyc", requireAuth, requireCsrf, async (request, response, next) => {
  try {
    const memberId = getMemberId(request as AuthRequest, response);
    if (!memberId) return;
    const details = kycSchema.parse(request.body);
    const encrypted = encryptKycDetails(details);
    const profile = await prisma.kycProfile.upsert({
      where: { userId: memberId },
      create: { userId: memberId, ...encrypted },
      update: encrypted,
      select: {
        panCiphertext: true,
        bankDataCiphertext: true,
        encryptionKeyVersion: true,
        updatedAt: true,
      },
    });
    response.status(200).json({
      profile: maskKycDetails(decryptKycDetails(profile), profile.updatedAt),
    });
  } catch (error) {
    if (error instanceof KycConfigurationError) {
      sendApiError(response, 503, "KYC encryption is not configured");
      return;
    }
    next(error);
  }
});

memberRouter.get("/profile", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    const memberId = getMemberId(authRequest, response);
    if (!memberId) return;

    const member = await prisma.user.findUnique({
      where: { id: memberId },
      select: {
        id: true,
        userId: true,
        fullName: true,
        email: true,
        mobile: true,
        status: true,
        level: true,
        referralCode: true,
        createdAt: true,
      },
    });
    if (!member) {
      sendApiError(response, 401, "Member account not found");
      return;
    }

    const [packages, purchases] = await Promise.all([
      prisma.package.findMany({
        orderBy: { level: "asc" },
        select: { level: true, name: true, pricePaise: true, gstRate: true },
      }),
      prisma.order.findMany({
        where: { userId: member.id, activatedAt: { not: null } },
        orderBy: [{ activatedAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          pricePaise: true,
          gstRate: true,
          status: true,
          activatedAt: true,
          package: { select: { level: true, name: true } },
          invoices: {
            orderBy: { issuedAt: "desc" },
            select: { id: true, invoiceNo: true, amountPaise: true, issuedAt: true },
          },
          creditNotes: {
            where: { recipientUserId: member.id },
            orderBy: { issuedAt: "desc" },
            select: {
              id: true,
              creditNoteNo: true,
              invoiceNo: true,
              recipientName: true,
              amountPaise: true,
              feePaise: true,
              gstRate: true,
              issuedAt: true,
            },
          },
        },
      }),
    ]);

    response.json({
      member: {
        userId: member.userId,
        fullName: member.fullName,
        email: member.email,
        mobile: member.mobile,
        status: member.status,
        level: member.level,
        createdAt: member.createdAt,
        referralCode: member.status === UserStatus.ACTIVE ? member.referralCode : null,
      },
      packages: packages.map((item) => ({
        ...item,
        gstRate: Number(item.gstRate),
        owned: item.level <= member.level,
        canPurchase: item.level === member.level + 1,
      })),
      purchases,
    });
  } catch (error) {
    next(error);
  }
});

memberRouter.get("/team", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    const memberId = getMemberId(authRequest, response);
    if (!memberId) return;
    const { search } = teamQuerySchema.parse(request.query);
    const referrals = await prisma.user.findMany({
      where: {
        sponsorId: memberId,
        ...(search
          ? {
              OR: [
                { fullName: { contains: search } },
                { userId: { contains: search } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        userId: true,
        fullName: true,
        level: true,
        status: true,
        createdAt: true,
      },
    });
    const levels = [...new Set(referrals.map(({ level }) => level).filter((level) => level > 0))];
    const packages = await prisma.package.findMany({
      where: { level: { in: levels } },
      select: { level: true, name: true },
    });
    const packageNames = new Map(packages.map((item) => [item.level, item.name]));

    response.json({
      members: referrals.map((referral) => ({
        userId: referral.userId,
        fullName: referral.fullName,
        package:
          referral.level > 0
            ? { level: referral.level, name: packageNames.get(referral.level) ?? null }
            : null,
        status: referral.status,
        joinedAt: referral.createdAt,
      })),
    });
  } catch (error) {
    next(error);
  }
});

memberRouter.post("/password", requireAuth, requireCsrf, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    const memberId = getMemberId(authRequest, response);
    if (!memberId) return;
    const input = passwordSchema.parse(request.body);
    const member = await prisma.user.findUnique({
      where: { id: memberId },
      select: { passwordHash: true },
    });
    if (!member || !(await argon2.verify(member.passwordHash, input.currentPassword))) {
      sendApiError(response, 403, "Current password is incorrect");
      return;
    }

    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    const changed = await prisma.$transaction(async (transaction) => {
      const result = await transaction.user.updateMany({
        where: { id: memberId, passwordHash: member.passwordHash },
        data: { passwordHash, mustChangePassword: false },
      });
      if (result.count !== 1) return false;
      await transaction.session.updateMany({
        where: { userId: memberId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return true;
    });
    if (!changed) {
      sendApiError(response, 409, "Password changed elsewhere; sign in and try again");
      return;
    }

    const cookieOptions = {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax" as const,
    };
    response.clearCookie("access_token", cookieOptions);
    response.clearCookie("refresh_token", { ...cookieOptions, path: "/" });
    response.status(204).send();
  } catch (error) {
    next(error);
  }
});
