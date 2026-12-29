import { createServer, type Server } from "node:http";
import { randomBytes, randomInt } from "node:crypto";
import argon2 from "argon2";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import { UserStatus } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { errorHandler } from "../middleware/error.js";
import { memberRouter } from "./member.js";

const runIntegration = process.env.RUN_MARIADB_MEMBER === "1";
const integrationSuite = runIntegration ? describe : describe.skip;

integrationSuite("member dashboard API on MariaDB 12.3", () => {
  let server: Server;
  let baseUrl: string;
  let sponsorId = "";
  let sponsorUserId = "";
  let directReferralUserId = "";
  let otherReferralUserId = "";
  let sponsorToken = "";
  let referralToken = "";
  let inactiveToken = "";
  let passwordHash = "";
  let sponsorOrderId = "";
  let referralOrderId = "";
  let referralInvoiceNo = "";
  let referralCreditNoteNo = "";
  let refundId = "";
  const previousKycEncryptionKey = process.env.KYC_ENCRYPTION_KEY;

  function token(userId: string) {
    return jwt.sign({ sub: userId, role: "member" }, process.env.JWT_ACCESS_SECRET!, {
      expiresIn: "15m",
    });
  }

  function authHeaders(accessToken: string, csrf = false) {
    return {
      Cookie: `access_token=${accessToken}${csrf ? "; csrf_token=member-test-csrf" : ""}`,
      ...(csrf ? { "Content-Type": "application/json", "X-CSRF-Token": "member-test-csrf" } : {}),
    };
  }

  async function createMember(input: {
    fullName: string;
    status?: UserStatus;
    level?: number;
    sponsorId?: string;
  }) {
    for (;;) {
      const userId = `LT${String(randomInt(1, 9_999_999)).padStart(7, "0")}`;
      if (!(await prisma.user.findUnique({ where: { userId }, select: { id: true } }))) {
        return prisma.user.create({
          data: {
            userId,
            fullName: input.fullName,
            email: `${randomBytes(8).toString("hex")}@gmail.com`,
            passwordHash,
            referralCode: `${randomBytes(3).toString("hex")}9`.slice(0, 7),
            status: input.status ?? UserStatus.ACTIVE,
            level: input.level ?? 0,
            sponsorId: input.sponsorId,
          },
          select: { id: true, userId: true, referralCode: true, fullName: true },
        });
      }
    }
  }

  async function createOrder(userId: string, packageLevel: number) {
    const packageItem = await prisma.package.findUniqueOrThrow({
      where: { level: packageLevel },
      select: { id: true, pricePaise: true, gstRate: true },
    });
    const order = await prisma.order.create({
      data: {
        userId,
        payerId: userId,
        packageId: packageItem.id,
        pricePaise: packageItem.pricePaise,
        gstRate: packageItem.gstRate,
        status: "paid",
        activatedAt: new Date(),
        refundEligibleUntil:
          packageLevel === 1 ? new Date(Date.now() + 24 * 60 * 60 * 1000) : null,
        refundClosedAt: packageLevel === 1 ? null : new Date(),
      },
      select: { id: true },
    });
    return order.id;
  }

  async function get(path: string, accessToken?: string) {
    return fetch(`${baseUrl}${path}`, {
      headers: accessToken ? authHeaders(accessToken) : undefined,
    });
  }

  beforeAll(async () => {
    if (!process.env.JWT_ACCESS_SECRET) {
      throw new Error("JWT_ACCESS_SECRET is required for member integration tests");
    }
    process.env.KYC_ENCRYPTION_KEY = "ab".repeat(32);
    const packageValues = [
      ["memberpart11astarter", 1, "Starter", 59900],
      ["memberpart11aintern", 2, "Intern", 119900],
      ["memberpart11aexplorer", 3, "Explorer", 249900],
      ["memberpart11amastery", 4, "Mastery", 599900],
    ] as const;
    for (const [id, level, name, pricePaise] of packageValues) {
      await prisma.package.create({
        data: { id, level, name, pricePaise, refundFeePaise: level === 1 ? 9900 : 0, gstRate: 18 },
      });
    }

    passwordHash = await argon2.hash("member-test-current-password", { type: argon2.argon2id });
    const sponsor = await createMember({ fullName: "Member dashboard sponsor", level: 1 });
    const otherSponsor = await createMember({ fullName: "Other dashboard sponsor", level: 2 });
    const directReferral = await createMember({
      fullName: "Direct dashboard referral",
      level: 2,
      sponsorId: sponsor.id,
    });
    const otherReferral = await createMember({
      fullName: "Other member referral",
      level: 1,
      sponsorId: otherSponsor.id,
    });
    const inactiveMember = await createMember({
      fullName: "Inactive dashboard member",
      status: UserStatus.INACTIVE,
    });
    sponsorId = sponsor.id;
    sponsorUserId = sponsor.userId;
    directReferralUserId = directReferral.userId;
    otherReferralUserId = otherReferral.userId;
    sponsorToken = token(sponsor.id);
    referralToken = token(directReferral.id);
    inactiveToken = token(inactiveMember.id);

    sponsorOrderId = await createOrder(sponsor.id, 1);
    await prisma.invoice.create({
      data: {
        orderId: sponsorOrderId,
        invoiceNo: `INV-MEMBER-${randomBytes(6).toString("hex")}`,
        amountPaise: 59900,
      },
      select: { invoiceNo: true },
    });
    referralOrderId = await createOrder(directReferral.id, 2);
    const refund = await prisma.refund.create({
      data: {
        orderId: referralOrderId,
        amountPaise: 119900,
        feePaise: 0,
        status: "completed",
        resolvedAt: new Date(),
      },
      select: { id: true },
    });
    refundId = refund.id;
    const referralInvoice = await prisma.invoice.create({
      data: {
        orderId: referralOrderId,
        invoiceNo: `INV-MEMBER-${randomBytes(6).toString("hex")}`,
        amountPaise: 119900,
      },
    });
    referralInvoiceNo = referralInvoice.invoiceNo;
    referralCreditNoteNo = `CN-MEMBER-${randomBytes(6).toString("hex")}`;
    await prisma.creditNote.create({
      data: {
        refundId,
        orderId: referralOrderId,
        recipientUserId: directReferral.id,
        creditNoteNo: referralCreditNoteNo,
        invoiceNo: referralInvoice.invoiceNo,
        recipientName: directReferral.fullName,
        amountPaise: 119900,
        feePaise: 0,
        gstRate: 18,
      },
    });
    await prisma.ledgerEntry.createMany({
      data: [
        {
          beneficiaryId: sponsor.id,
          type: "STARTER",
          amountPaise: 25000,
          sourceOrderId: sponsorOrderId,
          status: "PENDING",
        },
        {
          beneficiaryId: sponsor.id,
          type: "INTERN",
          amountPaise: 45000,
          sourceOrderId: sponsorOrderId,
          status: "AVAILABLE",
        },
        {
          beneficiaryId: sponsor.id,
          type: "EXPLORER",
          amountPaise: 75000,
          sourceOrderId: sponsorOrderId,
          status: "WASHED_OUT",
        },
        {
          beneficiaryId: sponsor.id,
          type: "MASTERY",
          amountPaise: 225000,
          sourceOrderId: sponsorOrderId,
          status: "CANCELLED",
        },
      ],
    });
    const sponsorWithdrawWallet = await prisma.wallet.create({
      data: { userId: sponsor.id, type: "WITHDRAW", balancePaise: 60000 },
      select: { id: true },
    });
    await prisma.walletTransaction.createMany({
      data: [
        {
          walletId: sponsorWithdrawWallet.id,
          direction: "CREDIT",
          amountPaise: 45000,
          type: "REFERRAL_BONUS",
          referenceType: "ledger_entry",
          referenceId: "member-test-released-bonus",
          idempotencyKey: `member-test-bonus:${randomBytes(8).toString("hex")}`,
        },
        {
          walletId: sponsorWithdrawWallet.id,
          direction: "CREDIT",
          amountPaise: 30000,
          type: "PACKAGE_REFUND",
          referenceType: "refund",
          referenceId: "member-test-refund",
          idempotencyKey: `member-test-refund:${randomBytes(8).toString("hex")}`,
        },
        {
          walletId: sponsorWithdrawWallet.id,
          direction: "DEBIT",
          amountPaise: 10000,
          type: "WITHDRAWAL_REQUEST",
          referenceType: "withdrawal_request",
          referenceId: "member-test-withdrawal",
          idempotencyKey: `member-test-withdrawal:${randomBytes(8).toString("hex")}`,
        },
        {
          walletId: sponsorWithdrawWallet.id,
          direction: "DEBIT",
          amountPaise: 5000,
          type: "TRANSFER_TO_MAIN",
          referenceType: "wallet_transfer",
          referenceId: "member-test-transfer",
          idempotencyKey: `member-test-transfer:${randomBytes(8).toString("hex")}`,
        },
      ],
    });

    await prisma.session.create({
      data: {
        userId: sponsor.id,
        tokenHash: randomBytes(32).toString("hex"),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/member", memberRouter);
    app.use(errorHandler);
    server = createServer(app);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          reject(new Error("Member integration server did not bind a TCP port"));
          return;
        }
        baseUrl = `http://127.0.0.1:${address.port}/api/member`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    if (previousKycEncryptionKey === undefined) {
      delete process.env.KYC_ENCRYPTION_KEY;
    } else {
      process.env.KYC_ENCRYPTION_KEY = previousKycEncryptionKey;
    }
    await prisma.$disconnect();
  });

  it("returns exact referral bonus status totals without cancelled entries", async () => {
    const response = await get("/bonuses", sponsorToken);
    expect(response.status).toBe(200);
    const summary = (await response.json()) as {
      totals: { pendingPaise: number; releasedPaise: number; washedOutPaise: number };
      byType: Record<string, { pendingPaise: number; releasedPaise: number; memberCount: number }>;
      metrics: { totalEarnedPaise: number; totalTakenPaise: number; balancePaise: number };
    };
    expect(summary.totals).toEqual({
      pendingPaise: 25000,
      releasedPaise: 45000,
      washedOutPaise: 75000,
    });
    expect(summary.byType.STARTER).toMatchObject({ pendingPaise: 25000, memberCount: 1 });
    expect(summary.byType.INTERN).toMatchObject({ releasedPaise: 45000, memberCount: 1 });
    expect(summary.byType.MASTERY.memberCount).toBe(0);
    expect(summary.metrics).toEqual({
      totalEarnedPaise: 75000,
      totalTakenPaise: 15000,
      balancePaise: 60000,
    });
    expect(summary.metrics.totalEarnedPaise - summary.metrics.totalTakenPaise).toBe(
      summary.metrics.balancePaise,
    );
    expect(JSON.stringify(summary)).not.toContain(otherReferralUserId);
  });

  it("encrypts member KYC data at rest and only returns masked values", async () => {
    const input = {
      pan: "ABCDE1234F",
      accountHolderName: "Sample Member",
      accountNumber: "123456789012",
      ifsc: "HDFC0001234",
    };
    const savedResponse = await fetch(`${baseUrl}/kyc`, {
      method: "PUT",
      headers: authHeaders(sponsorToken, true),
      body: JSON.stringify(input),
    });
    expect(savedResponse.status).toBe(200);
    const saved = (await savedResponse.json()) as KycApiResponse;
    expect(saved.profile).not.toBeNull();
    if (!saved.profile) throw new Error("KYC save response did not include a profile");
    expect(saved.profile).toMatchObject({
      pan: "•••• 234F",
      accountHolderName: "S••••• M•••••",
      accountNumber: "•••• 9012",
      ifsc: "•••••••••••",
    });
    expect(JSON.stringify(saved)).not.toContain(input.pan);
    expect(JSON.stringify(saved)).not.toContain(input.accountNumber);

    const stored = await prisma.kycProfile.findUniqueOrThrow({ where: { userId: sponsorId } });
    expect(stored.encryptionKeyVersion).toBe("v1");
    expect(stored.panHash).toEqual(expect.any(String));
    expect(Buffer.from(stored.panCiphertext ?? []).toString("utf8")).not.toContain(input.pan);
    expect(Buffer.from(stored.bankDataCiphertext ?? []).toString("utf8")).not.toContain(input.accountNumber);

    const loadedResponse = await get("/kyc", sponsorToken);
    const loaded = (await loadedResponse.json()) as KycApiResponse;
    expect(loadedResponse.status).toBe(200);
    expect(loaded.profile).toEqual(saved.profile);
    expect(JSON.stringify(loaded)).not.toContain(input.accountHolderName);
  });

  it("validates and protects KYC endpoints for members only", async () => {
    const invalid = await fetch(`${baseUrl}/kyc`, {
      method: "PUT",
      headers: authHeaders(sponsorToken, true),
      body: JSON.stringify({
        pan: "not-a-pan",
        accountHolderName: "Sample Member",
        accountNumber: "123456789012",
        ifsc: "HDFC0001234",
      }),
    });
    expect(invalid.status).toBe(400);

    const noCsrf = await fetch(`${baseUrl}/kyc`, {
      method: "PUT",
      headers: { Cookie: `access_token=${sponsorToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        pan: "ABCDE1234F",
        accountHolderName: "Sample Member",
        accountNumber: "123456789012",
        ifsc: "HDFC0001234",
      }),
    });
    expect(noCsrf.status).toBe(403);
    expect((await get("/kyc")).status).toBe(401);
    expect((await get("/bonuses")).status).toBe(401);
    const otherMemberKyc = await get(`/kyc?userId=${sponsorId}`, referralToken);
    expect(otherMemberKyc.status).toBe(200);
    expect((await otherMemberKyc.json() as KycApiResponse).profile).toBeNull();
    const otherMemberBonuses = await get(`/bonuses?userId=${sponsorId}`, referralToken);
    expect(otherMemberBonuses.status).toBe(200);
    expect((await otherMemberBonuses.json()).totals.pendingPaise).toBe(0);

    const adminToken = jwt.sign(
      { sub: "member-dashboard-test-admin", role: "admin" },
      process.env.JWT_ACCESS_SECRET!,
      { expiresIn: "15m" },
    );
    expect((await get("/kyc", adminToken)).status).toBe(403);
    expect((await get("/bonuses", adminToken)).status).toBe(403);

    const configuredKey = process.env.KYC_ENCRYPTION_KEY;
    delete process.env.KYC_ENCRYPTION_KEY;
    try {
      const missingKey = await fetch(`${baseUrl}/kyc`, {
        method: "PUT",
        headers: authHeaders(referralToken, true),
        body: JSON.stringify({
          pan: "ABCDE1234F",
          accountHolderName: "Sample Member",
          accountNumber: "123456789012",
          ifsc: "HDFC0001234",
        }),
      });
      expect(missingKey.status).toBe(503);
    } finally {
      if (configuredKey === undefined) delete process.env.KYC_ENCRYPTION_KEY;
      else process.env.KYC_ENCRYPTION_KEY = configuredKey;
    }
  });

  it("returns only the authenticated member's own details and purchase documents", async () => {
    const sponsorResponse = await get("/profile", sponsorToken);
    expect(sponsorResponse.status).toBe(200);
    const sponsorProfile = (await sponsorResponse.json()) as {
      member: { userId: string; fullName: string; referralCode: string | null };
      purchases: { id: string; invoices: { invoiceNo: string }[]; creditNotes: unknown[] }[];
    };
    expect(sponsorProfile.member.userId).toBe(sponsorUserId);
    expect(sponsorProfile.member.fullName).toBe("Member dashboard sponsor");
    expect(sponsorProfile.member.referralCode).toEqual(expect.any(String));
    expect(sponsorProfile.purchases.map(({ id }) => id)).toEqual([sponsorOrderId]);
    expect(sponsorProfile.purchases[0].invoices).toHaveLength(1);
    expect(sponsorProfile.purchases[0].creditNotes).toEqual([]);
    expect(JSON.stringify(sponsorProfile)).not.toContain(directReferralUserId);
    expect(JSON.stringify(sponsorProfile)).not.toContain(otherReferralUserId);

    const referralResponse = await get("/profile", referralToken);
    expect(referralResponse.status).toBe(200);
    const referralProfile = (await referralResponse.json()) as {
      member: { userId: string };
      purchases: {
        invoices: { invoiceNo: string }[];
        creditNotes: { creditNoteNo: string; invoiceNo: string | null }[];
      }[];
    };
    expect(referralProfile.member.userId).toBe(directReferralUserId);
    expect(referralProfile.purchases[0].invoices[0].invoiceNo).toBe(referralInvoiceNo);
    expect(referralProfile.purchases[0].creditNotes).toEqual([
      expect.objectContaining({ creditNoteNo: referralCreditNoteNo, invoiceNo: referralInvoiceNo }),
    ]);

    const inactiveResponse = await get("/profile", inactiveToken);
    const inactiveProfile = (await inactiveResponse.json()) as {
      member: { referralCode: string | null };
    };
    expect(inactiveResponse.status).toBe(200);
    expect(inactiveProfile.member.referralCode).toBeNull();
  });

  it("returns only direct referrals, with search confined to that sponsor", async () => {
    const response = await get("/team", sponsorToken);
    expect(response.status).toBe(200);
    const team = (await response.json()) as {
      members: { userId: string; fullName: string; package: { level: number } | null }[];
    };
    expect(team.members).toHaveLength(1);
    expect(team.members[0]).toMatchObject({
      userId: directReferralUserId,
      fullName: "Direct dashboard referral",
      package: { level: 2, name: "Intern" },
    });
    expect(JSON.stringify(team)).not.toContain(otherReferralUserId);

    const searchResponse = await get(`/team?search=${encodeURIComponent(otherReferralUserId)}`, sponsorToken);
    const searched = (await searchResponse.json()) as { members: unknown[] };
    expect(searchResponse.status).toBe(200);
    expect(searched.members).toHaveLength(0);

    const referralResponse = await get("/team", referralToken);
    const referralTeam = (await referralResponse.json()) as { members: unknown[] };
    expect(referralResponse.status).toBe(200);
    expect(referralTeam.members).toHaveLength(0);
  });

  it("denies unauthenticated and admin requests and ignores cross-member selectors", async () => {
    const unauthenticated = await get("/team");
    expect(unauthenticated.status).toBe(401);

    const adminToken = jwt.sign(
      { sub: "member-dashboard-test-admin", role: "admin" },
      process.env.JWT_ACCESS_SECRET!,
      { expiresIn: "15m" },
    );
    const adminResponse = await get("/team", adminToken);
    expect(adminResponse.status).toBe(403);

    const selectedOtherMember = await get(`/profile?userId=${otherReferralUserId}`, sponsorToken);
    const selectedProfile = (await selectedOtherMember.json()) as {
      member: { userId: string };
    };
    expect(selectedOtherMember.status).toBe(200);
    expect(selectedProfile.member.userId).toBe(sponsorUserId);
  });

  it("requires CSRF and the current password to change a member password", async () => {
    const invalidCsrf = await fetch(`${baseUrl}/password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `access_token=${sponsorToken}`,
      },
      body: JSON.stringify({
        currentPassword: "member-test-current-password",
        password: "member-test-new-password",
        confirmPassword: "member-test-new-password",
      }),
    });
    expect(invalidCsrf.status).toBe(403);

    const wrongPassword = await fetch(`${baseUrl}/password`, {
      method: "POST",
      headers: authHeaders(sponsorToken, true),
      body: JSON.stringify({
        currentPassword: "incorrect-password",
        password: "member-test-new-password",
        confirmPassword: "member-test-new-password",
      }),
    });
    expect(wrongPassword.status).toBe(403);

    const changed = await fetch(`${baseUrl}/password`, {
      method: "POST",
      headers: authHeaders(sponsorToken, true),
      body: JSON.stringify({
        currentPassword: "member-test-current-password",
        password: "member-test-new-password",
        confirmPassword: "member-test-new-password",
      }),
    });
    expect(changed.status).toBe(204);
    const member = await prisma.user.findUniqueOrThrow({
      where: { id: sponsorId },
      select: { passwordHash: true },
    });
    expect(await argon2.verify(member.passwordHash, "member-test-new-password")).toBe(true);
    expect(await prisma.session.count({ where: { userId: sponsorId, revokedAt: null } })).toBe(0);
  });
});

type KycApiResponse = {
  profile: {
    pan: string;
    accountHolderName: string;
    accountNumber: string;
    ifsc: string;
    updatedAt: string;
  } | null;
};
