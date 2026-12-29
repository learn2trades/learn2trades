import { createServer, type Server } from "node:http";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import argon2 from "argon2";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import {
  ContentType,
  JobStatus,
  LedgerEntryStatus,
  QrTopUpStatus,
  UserStatus,
  WalletDirection,
  WalletType,
} from "@prisma/client";
import { errorHandler } from "../middleware/error.js";
import { jobsRouter } from "../routes/jobs.js";
import { memberLibraryRouter } from "../routes/library.js";
import { adminRefundRouter, memberRefundRouter } from "../routes/refunds.js";
import { adminWalletRouter, memberWalletRouter } from "../routes/wallets.js";
import { sendEmail } from "./email.js";
import {
  activatePackage,
  approveQrTopUp,
  findActivationTarget,
  getWalletSummary,
  listAdminQrTopUps,
  releasePendingBonusesForOrder,
  requestWithdrawal,
  releaseDueBonuses,
  submitQrTopUp,
  transferWithdrawToMain,
} from "./wallets.js";
import { prisma } from "../lib/prisma.js";
import { encryptKycDetails } from "./kyc.js";

jest.mock("./email.js", () => ({
  sendEmail: jest.fn().mockResolvedValue({}),
}));

const runIntegration = process.env.RUN_MARIADB_WALLETS === "1";
const integrationSuite = runIntegration ? describe : describe.skip;
const REFUND_RETRY_WAIT_MS = 2 * 60 * 60 * 1000;
const REFUND_RETRY_EXTENSION_MS = 2 * 60 * 60 * 1000;

type TestMember = { id: string; userId: string };
type TestMembers = {
  sponsor: TestMember;
  payer: TestMember;
  recipientA: TestMember;
  recipientB: TestMember;
  racePayer: TestMember;
  raceRecipientA: TestMember;
  raceRecipientB: TestMember;
  bonusMember: TestMember;
  otherMember: TestMember;
};

integrationSuite("Part 6 wallets and activation on MariaDB 12.3", () => {
  let server: Server;
  let baseUrl: string;
  let adminToken = "";
  let memberToken = "";
  let adminId = "";
  let adminPassword = "";
  let rootId = "";
  let originalStorageDirectory: string | undefined;
  let originalCronSecret: string | undefined;
  let cronSecret = "";
  const createdUsers: { id: string; userId: string }[] = [];
  const screenshotKeys: string[] = [];
  const temporaryDirectory = path.join(os.tmpdir(), `learn2trades-wallet-tests-${randomUUID()}`);
  let members: TestMembers;

  async function createMember(name: string, sponsorId?: string, userIdOverride?: string) {
    const suffix = randomInt(1, 9_999_999);
    const member = await prisma.user.create({
      data: {
        userId: userIdOverride ?? `LT${String(suffix).padStart(7, "0")}`,
        fullName: name,
        email: `wallet-${randomUUID()}@gmail.com`,
        passwordHash: "wallet-integration-test",
        referralCode: `${randomBytes(3).toString("hex")}9`.slice(0, 7),
        status: UserStatus.INACTIVE,
        ...(sponsorId ? { sponsorId } : {}),
      },
      select: { id: true, userId: true },
    });
    createdUsers.push(member);
    await prisma.kycProfile.create({
      data: {
        userId: member.id,
        ...encryptKycDetails({
          pan: "ABCDE1234F",
          accountHolderName: name,
          accountNumber: "123456789012",
          ifsc: "ABCD0123456",
          upiNumber: "9876543210",
          upiId: "member@upi",
        }),
      },
    });
    return member;
  }

  async function fundMainWallet(userId: string, amountPaise: number) {
    const wallet = await prisma.wallet.upsert({
      where: { userId_type: { userId, type: WalletType.MAIN } },
      create: { userId, type: WalletType.MAIN },
      update: {},
    });
    await prisma.$transaction(async (transaction) => {
      await transaction.wallet.update({
        where: { id: wallet.id },
        data: { balancePaise: { increment: amountPaise } },
      });
      await transaction.walletTransaction.create({
        data: {
          walletId: wallet.id,
          direction: WalletDirection.CREDIT,
          amountPaise,
          type: "TEST_FUNDING",
          referenceType: "test_fixture",
          referenceId: randomUUID().replaceAll("-", "").slice(0, 30),
          idempotencyKey: `wallet-bonus-test-fund:${randomUUID()}`,
        },
      });
    });
  }

  async function createAssignedContent(type: ContentType, packageLevel: number) {
    const content = await prisma.contentItem.create({
      data: { type, title: `Bonus release ${type} fixture ${randomUUID()}` },
      select: { id: true },
    });
    const packageItem = await prisma.package.findUniqueOrThrow({
      where: { level: packageLevel },
      select: { id: true },
    });
    await prisma.packageContent.create({
      data: { packageId: packageItem.id, contentItemId: content.id },
    });
    return content.id;
  }

  function memberAccessHeaders(userId: string) {
    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret) throw new Error("JWT_ACCESS_SECRET is required for library integration tests");
    const token = jwt.sign({ sub: userId, role: "member" }, secret);
    return { ...authHeaders(token, true), "Content-Type": "application/json" };
  }

  function requestLibraryConfirmation(userId: string, contentItemId: string, confirm: boolean) {
    return fetch(`${baseUrl}/api/library/${encodeURIComponent(contentItemId)}/access`, {
      method: "POST",
      headers: memberAccessHeaders(userId),
      body: JSON.stringify({ confirm }),
    });
  }

  function requestRefund(userId: string, orderId: string, key = randomUUID()) {
    return fetch(`${baseUrl}/api/refunds/${encodeURIComponent(orderId)}`, {
      method: "POST",
      headers: { ...memberAccessHeaders(userId), "Idempotency-Key": key },
    });
  }

  function decideRefund(refundId: string, decision: "accept" | "decline", reason?: string) {
    return fetch(`${baseUrl}/api/admin/refunds/${encodeURIComponent(refundId)}/${decision}`, {
      method: "POST",
      headers: { ...authHeaders(adminToken, true), "Content-Type": "application/json" },
      ...(reason ? { body: JSON.stringify({ reason }) } : {}),
    });
  }

  async function createScreenshot() {
    const filePath = path.join(temporaryDirectory, `${randomUUID()}.png`);
    const image = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Y5cAAAAASUVORK5CYII=",
      "base64",
    );
    await writeFile(filePath, image);
    return { path: filePath, originalname: "proof.png", mimetype: "image/png", size: image.length };
  }

  function authHeaders(token: string, csrf = false) {
    return {
      Cookie: `access_token=${token}; csrf_token=wallet-test-csrf`,
      ...(csrf ? { "X-CSRF-Token": "wallet-test-csrf" } : {}),
    };
  }

  async function uploadCompanyQr(input: {
    token: string;
    password: string;
    name?: string;
    upiId?: string;
    bankName?: string;
    bankAccountNumber?: string;
    bankIfsc?: string;
    bytes?: Buffer;
    fileName?: string;
    mimeType?: string;
  }) {
    const form = new FormData();
    form.set("payeeName", input.name ?? "Learn 2 Trades");
    form.set("upiId", input.upiId ?? "company-test@upi");
    form.set("bankName", input.bankName ?? "");
    form.set("bankAccountNumber", input.bankAccountNumber ?? "");
    form.set("bankIfsc", input.bankIfsc ?? "");
    form.set("password", input.password);
    const imageBytes =
      input.bytes ??
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Y5cAAAAASUVORK5CYII=",
        "base64",
      );
    form.set(
      "qrImage",
      new Blob([Uint8Array.from(imageBytes)], { type: input.mimeType ?? "image/png" }),
      input.fileName ?? "company.png",
    );
    return fetch(`${baseUrl}/api/admin/wallets/company-qr`, {
      method: "POST",
      headers: authHeaders(input.token, true),
      body: form,
    });
  }

  async function submitTopUpRequest(utr: string, token = memberToken) {
    const form = new FormData();
    form.set("amountPaise", "100");
    form.set("utr", utr);
    form.set(
      "screenshot",
      new Blob(
        [
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Y5cAAAAASUVORK5CYII=",
            "base64",
          ),
        ],
        { type: "image/png" },
      ),
      "proof.png",
    );
    return fetch(`${baseUrl}/api/wallets/qr-top-ups`, {
      method: "POST",
      headers: authHeaders(token, true),
      body: form,
    });
  }

  beforeAll(async () => {
    const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
    expect(["127.0.0.1", "localhost", "::1"]).toContain(databaseUrl.hostname);
    expect(databaseUrl.port).toBe("3307");
    const databaseName = databaseUrl.pathname.slice(1);
    expect(databaseName).toBe(process.env.WALLET_TEST_DATABASE);
    expect(databaseName).toMatch(/^learn2trades_wallet_test_\d+$/);
    const [target] = await prisma.$queryRaw<
      Array<{
        databaseName: string;
        serverVersion: string;
        serverPort: number;
        snapshotIsolation: unknown;
      }>
    >`SELECT DATABASE() AS databaseName, VERSION() AS serverVersion, @@port AS serverPort, @@innodb_snapshot_isolation AS snapshotIsolation`;
    expect(target.databaseName).toBe(process.env.WALLET_TEST_DATABASE);
    expect(target.serverVersion).toMatch(/^12\.3\./);
    expect(Number(target.serverPort)).toBe(3307);
    expect(["ON", "1", "TRUE"]).toContain(String(target.snapshotIsolation).toUpperCase());
    expect(await prisma.package.count()).toBe(4);
    await mkdir(temporaryDirectory, { recursive: true });
    originalStorageDirectory = process.env.QR_TOPUP_STORAGE_DIR;
    process.env.QR_TOPUP_STORAGE_DIR = path.join(temporaryDirectory, "private");
    process.env.KYC_ENCRYPTION_KEY = "ab".repeat(32);
    originalCronSecret = process.env.CRON_SECRET;
    cronSecret = randomBytes(48).toString("hex");
    process.env.CRON_SECRET = cronSecret;

    const root = await prisma.user.create({
      data: {
        userId: "LT0000001",
        fullName: "Learn2Trades test root",
        email: `wallet-root-${randomUUID()}@example.test`,
        passwordHash: "wallet-integration-test",
        referralCode: `${randomBytes(3).toString("hex")}9`.slice(0, 7),
        level: 4,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    rootId = root.id;
    await prisma.matrixNode.createMany({
      data: [1, 2, 3, 4].map((tier) => ({
        id: `wallet-root-${tier}-${randomUUID().replaceAll("-", "").slice(0, 8)}`,
        tier,
        userId: root.id,
        sequenceNo: 1,
      })),
    });

    adminPassword = "wallet-integration-passphrase";
    const passwordHash = await argon2.hash(adminPassword, {
      type: argon2.argon2id,
    });
    const admin = await prisma.admin.create({
      data: { name: "Wallet test admin", loginId: `walletadmin-${randomUUID()}`, passwordHash },
      select: { id: true },
    });
    adminId = admin.id;
    const sponsor = await createMember("Wallet test sponsor");
    const payer = await createMember("Wallet test payer");
    const recipientA = await createMember("Wallet recipient A", sponsor.id);
    const recipientB = await createMember("Wallet recipient B");
    const racePayer = await createMember("Wallet race payer");
    const raceRecipientA = await createMember("Wallet race recipient A");
    const raceRecipientB = await createMember("Wallet race recipient B");
    const bonusMember = await createMember("Wallet bonus member");
    const otherMember = await createMember("Wallet other member");
    members = {
      sponsor,
      payer,
      recipientA,
      recipientB,
      racePayer,
      raceRecipientA,
      raceRecipientB,
      bonusMember,
      otherMember,
    };

    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret || secret.length < 32)
      throw new Error("JWT_ACCESS_SECRET must be set for wallet tests");
    adminToken = jwt.sign({ sub: admin.id, role: "admin" }, secret);
    memberToken = jwt.sign({ sub: otherMember.id, role: "member" }, secret);

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/wallets", memberWalletRouter);
    app.use("/api/admin/wallets", adminWalletRouter);
    app.use("/api/refunds", memberRefundRouter);
    app.use("/api/admin/refunds", adminRefundRouter);
    app.use("/api/library", memberLibraryRouter);
    app.use("/jobs", jobsRouter);
    app.use(errorHandler);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Could not start wallet integration test server");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    const privateDirectory =
      process.env.QR_TOPUP_STORAGE_DIR?.trim() ||
      path.join(os.tmpdir(), "learn2trades-private-topups");
    await Promise.all(
      screenshotKeys.map((key) => rm(path.join(privateDirectory, key), { force: true })),
    );
    await rm(temporaryDirectory, { recursive: true, force: true });
    if (originalStorageDirectory === undefined) delete process.env.QR_TOPUP_STORAGE_DIR;
    else process.env.QR_TOPUP_STORAGE_DIR = originalStorageDirectory;
    if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalCronSecret;
    await prisma.$disconnect();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("requires a configured company QR and audits authenticated, password-confirmed uploads", async () => {
    const missingQrResponse = await fetch(`${baseUrl}/api/wallets/company-qr`, {
      headers: authHeaders(memberToken),
    });
    expect(missingQrResponse.status).toBe(200);
    expect(await missingQrResponse.json()).toBeNull();
    expect(
      (
        await fetch(`${baseUrl}/api/wallets/company-qr/image`, {
          headers: authHeaders(memberToken),
        })
      ).status,
    ).toBe(404);
    expect((await fetch(`${baseUrl}/api/wallets/company-qr/image`)).status).toBe(401);
    expect((await submitTopUpRequest("123456789012")).status).toBe(503);

    const memberUpload = await uploadCompanyQr({
      token: memberToken,
      password: adminPassword,
    });
    expect(memberUpload.status).toBe(403);

    const wrongPassword = await uploadCompanyQr({ token: adminToken, password: "wrong-password" });
    expect(wrongPassword.status).toBe(401);

    const wrongFileType = await uploadCompanyQr({
      token: adminToken,
      password: adminPassword,
      bytes: Buffer.from("not actually a PNG"),
    });
    expect(wrongFileType.status).toBe(400);

    const oversizedImage = await uploadCompanyQr({
      token: adminToken,
      password: adminPassword,
      bytes: Buffer.alloc(2 * 1024 * 1024 + 1, 0x41),
    });
    expect(oversizedImage.status).toBe(413);

    const initialUpload = await uploadCompanyQr({
      token: adminToken,
      password: adminPassword,
      bankName: "Test Bank",
      bankAccountNumber: "1234567890",
      bankIfsc: "TEST0000000",
    });
    expect(initialUpload.status).toBe(201);
    const initial = (await initialUpload.json()) as { id: number; imageUrl: string };
    const firstHistory = await fetch(`${baseUrl}/api/admin/wallets/company-qr`, {
      headers: authHeaders(adminToken),
    });
    expect(await firstHistory.json()).toMatchObject([
      {
        id: initial.id,
        payeeName: "Learn 2 Trades",
        upiId: "company-test@upi",
        bankName: "Test Bank",
        bankAccountNumber: "1234567890",
        bankIfsc: "TEST0000000",
        createdAt: expect.any(String),
        changedBy: { loginId: expect.stringContaining("walletadmin-") },
      },
    ]);

    const memberQrResponse = await fetch(`${baseUrl}/api/wallets/company-qr`, {
      headers: authHeaders(memberToken),
    });
    expect(await memberQrResponse.json()).toMatchObject({
      id: initial.id,
      imageUrl: "/wallets/company-qr/image",
      downloadName: expect.stringMatching(/^company-payment-qr-\d+\.png$/),
    });
    const memberImage = await fetch(`${baseUrl}/api/wallets/company-qr/image`, {
      headers: authHeaders(memberToken),
    });
    expect(memberImage.status).toBe(200);
    expect(memberImage.headers.get("cache-control")).toContain("no-store");
    expect(memberImage.headers.get("content-type")).toContain("image/png");
    expect(
      (
        await fetch(`${baseUrl}/api/admin/wallets/company-qr/${initial.id}/image`, {
          headers: authHeaders(memberToken),
        })
      ).status,
    ).toBe(403);

    for (const invalidUtr of ["12345678901", "12345678901!", ""]) {
      expect((await submitTopUpRequest(invalidUtr)).status).toBe(400);
    }
    const apiUtr = String(randomInt(0, 1_000_000_000_000)).padStart(12, "0");
    const apiTopUp = await submitTopUpRequest(apiUtr);
    expect(apiTopUp.status).toBe(201);
    const apiTopUpResult = (await apiTopUp.json()) as { id: string };
    const apiTopUpRecord = await prisma.qrTopUp.findUniqueOrThrow({
      where: { id: apiTopUpResult.id },
      select: { screenshotKey: true },
    });
    screenshotKeys.push(apiTopUpRecord.screenshotKey);
    expect((await submitTopUpRequest(apiUtr)).status).toBe(409);

    const replacement = await uploadCompanyQr({
      token: adminToken,
      password: adminPassword,
      name: "Learn 2 Trades New",
      upiId: "new-company@upi",
    });
    expect(replacement.status).toBe(201);
    const replacementResult = (await replacement.json()) as { id: number };
    const historyResponse = await fetch(`${baseUrl}/api/admin/wallets/company-qr`, {
      headers: authHeaders(adminToken),
    });
    const history = (await historyResponse.json()) as { id: number }[];
    expect(history.map(({ id }) => id)).toEqual([replacementResult.id, initial.id]);
    const auditEntries = await prisma.auditLog.findMany({
      where: { entityType: "company_payment_qr", actorAdminId: adminId },
      select: { action: true, entityId: true, createdAt: true },
    });
    expect(auditEntries).toHaveLength(2);
    expect(auditEntries.every((entry) => entry.action === "company_payment_qr.replaced")).toBe(
      true,
    );
    expect(auditEntries.every((entry) => entry.createdAt instanceof Date)).toBe(true);
    expect(
      (
        await fetch(`${baseUrl}/api/admin/wallets/company-qr/${initial.id}/image`, {
          headers: authHeaders(adminToken),
        })
      ).status,
    ).toBe(200);
  });

  it("keeps top-ups private and idempotent and serializes wallet changes and activation", async () => {
    const [starter, intern] = await Promise.all([
      prisma.package.findUniqueOrThrow({ where: { level: 1 } }),
      prisma.package.findUniqueOrThrow({ where: { level: 2 } }),
    ]);

    const screenshot = await createScreenshot();
    const topUp = await submitQrTopUp({
      userId: members.payer.id,
      amountPaise: starter.pricePaise,
      utr: String(randomInt(0, 1_000_000_000_000)).padStart(12, "0"),
      screenshot,
    });
    const storedTopUp = await prisma.qrTopUp.findUniqueOrThrow({
      where: { id: topUp.id },
      select: { screenshotKey: true },
    });
    screenshotKeys.push(storedTopUp.screenshotKey);
    expect(storedTopUp.screenshotKey).toMatch(/^[\da-f-]{36}\.png$/);
    expect((await listAdminQrTopUps()).find(({ id }) => id === topUp.id)?.screenshotUrl).toBe(
      `/admin/wallets/qr-top-ups/${topUp.id}/screenshot`,
    );

    const duplicateScreenshot = await createScreenshot();
    await expect(
      submitQrTopUp({
        userId: members.otherMember.id,
        amountPaise: 100,
        utr: topUp.utr,
        screenshot: duplicateScreenshot,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await rm(duplicateScreenshot.path, { force: true });
    await rm(screenshot.path, { force: true });

    const approvalReason = "Bank statement matched";
    const approvalResponse = await fetch(
      `${baseUrl}/api/admin/wallets/qr-top-ups/${topUp.id}/approve`,
      {
        method: "POST",
        headers: { ...authHeaders(adminToken, true), "Content-Type": "application/json" },
        body: JSON.stringify({ reason: approvalReason }),
      },
    );
    expect(approvalResponse.status).toBe(200);
    expect(await approvalResponse.json()).toMatchObject({ status: QrTopUpStatus.APPROVED });
    await expect(approveQrTopUp(topUp.id, adminId, approvalReason)).rejects.toMatchObject({
      status: 409,
    });
    expect((await prisma.qrTopUp.findUniqueOrThrow({ where: { id: topUp.id } })).reviewReason).toBe(
      approvalReason,
    );
    const payerMain = await prisma.wallet.findUniqueOrThrow({
      where: { userId_type: { userId: members.payer.id, type: WalletType.MAIN } },
    });
    expect(payerMain.balancePaise).toBe(starter.pricePaise);

    const duplicateUtrScreenshot = await createScreenshot();
    await prisma.wallet.upsert({
      where: { userId_type: { userId: members.otherMember.id, type: WalletType.MAIN } },
      create: { userId: members.otherMember.id, type: WalletType.MAIN },
      update: {},
    });
    await expect(
      submitQrTopUp({
        userId: members.otherMember.id,
        amountPaise: 101,
        utr: topUp.utr,
        screenshot: duplicateUtrScreenshot,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await rm(duplicateUtrScreenshot.path, { force: true });

    const screenshotResponse = await fetch(
      `${baseUrl}/api/admin/wallets/qr-top-ups/${topUp.id}/screenshot`,
      { headers: authHeaders(adminToken) },
    );
    expect(screenshotResponse.status).toBe(200);
    expect(screenshotResponse.headers.get("cache-control")).toContain("no-store");
    expect(screenshotResponse.headers.get("content-type")).toContain("image/png");

    const otherSummaryResponse = await fetch(`${baseUrl}/api/wallets`, {
      headers: authHeaders(memberToken),
    });
    expect(otherSummaryResponse.status).toBe(200);
    const otherSummary = (await otherSummaryResponse.json()) as {
      topUps: { utr: string }[];
      wallets: { main: { balancePaise: number } };
    };
    expect(otherSummary.topUps.some(({ utr }) => utr === topUp.utr)).toBe(false);
    expect(otherSummary.wallets.main.balancePaise).toBe(0);
    expect(
      (await fetch(`${baseUrl}/api/admin/wallets`, { headers: authHeaders(memberToken) })).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/admin/wallets/qr-top-ups/${topUp.id}/screenshot`, {
          headers: authHeaders(memberToken),
        })
      ).status,
    ).toBe(403);

    const rejectedTopUp = await prisma.qrTopUp.create({
      data: {
        userId: members.otherMember.id,
        amountPaise: 1_000,
        utr: String(randomInt(0, 1_000_000_000_000)).padStart(12, "0"),
        screenshotKey: `${randomUUID()}.png`,
      },
    });
    const rejectResponse = await fetch(
      `${baseUrl}/api/admin/wallets/qr-top-ups/${rejectedTopUp.id}/reject`,
      {
        method: "POST",
        headers: { ...authHeaders(adminToken, true), "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "UTR not present in the bank statement" }),
      },
    );
    expect(rejectResponse.status).toBe(200);
    expect(await rejectResponse.json()).toMatchObject({
      status: QrTopUpStatus.REJECTED,
      rejectionReason: "UTR not present in the bank statement",
    });
    await expect(approveQrTopUp(rejectedTopUp.id, adminId, approvalReason)).rejects.toMatchObject({
      status: 409,
    });

    await expect(
      activatePackage(members.otherMember.id, members.recipientA.userId, randomUUID()),
    ).rejects.toMatchObject({ status: 409 });
    const purchaseKeys = [randomUUID(), randomUUID()];
    const purchaseAttempts = await Promise.allSettled([
      activatePackage(members.payer.id, members.recipientA.userId, purchaseKeys[0]),
      activatePackage(members.payer.id, members.recipientB.userId, purchaseKeys[1]),
    ]);
    expect(purchaseAttempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(purchaseAttempts.filter((result) => result.status === "rejected")).toHaveLength(1);
    const successfulPurchaseIndex = purchaseAttempts.findIndex(
      (result) => result.status === "fulfilled",
    );
    const successfulRecipient =
      successfulPurchaseIndex === 0 ? members.recipientA : members.recipientB;
    await expect(
      activatePackage(
        members.payer.id,
        successfulRecipient.userId,
        purchaseKeys[successfulPurchaseIndex],
      ),
    ).resolves.toMatchObject({
      replayed: true,
      package: { level: 1 },
      pricePaise: starter.pricePaise,
    });
    const firstActivation = await prisma.order.findFirstOrThrow({
      where: { payerId: members.payer.id },
      include: { package: { select: { level: true } } },
    });
    expect(firstActivation.package.level).toBe(1);
    expect(firstActivation.userId).not.toBe(members.payer.id);
    const activatedRecipient = createdUsers.find((user) => user.id === firstActivation.userId);
    expect(activatedRecipient).toBeDefined();
    const nextPackage = await findActivationTarget(activatedRecipient!.userId);
    expect(nextPackage).toMatchObject({ currentLevel: 1, status: UserStatus.ACTIVE });
    expect(nextPackage.nextPackage.level).toBe(2);
    expect(firstActivation.refundEligibleUntil?.getTime()).toBeGreaterThan(Date.now());

    const secondTopUp = await prisma.qrTopUp.create({
      data: {
        userId: members.payer.id,
        amountPaise: intern.pricePaise,
        utr: `LEVEL2-${randomUUID()}`,
        screenshotKey: `${randomUUID()}.png`,
      },
    });
    await approveQrTopUp(secondTopUp.id, adminId, approvalReason);
    const secondActivation = await activatePackage(
      members.payer.id,
      activatedRecipient!.userId,
      randomUUID(),
    );
    expect(secondActivation.package.level).toBe(2);
    const closedEarlierOrder = await prisma.order.findUniqueOrThrow({
      where: { id: firstActivation.id },
    });
    expect(closedEarlierOrder.refundClosedAt).not.toBeNull();
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: activatedRecipient!.id } })).level,
    ).toBe(2);

    const raceTopUp = await prisma.qrTopUp.create({
      data: {
        userId: members.racePayer.id,
        amountPaise: starter.pricePaise,
        utr: `RACE-${randomUUID()}`,
        screenshotKey: `${randomUUID()}.png`,
      },
    });
    await approveQrTopUp(raceTopUp.id, adminId, approvalReason);
    const simultaneousPurchases = await Promise.allSettled([
      activatePackage(members.racePayer.id, members.raceRecipientA.userId, randomUUID()),
      activatePackage(members.racePayer.id, members.raceRecipientB.userId, randomUUID()),
    ]);
    expect(simultaneousPurchases.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(simultaneousPurchases.filter((result) => result.status === "rejected")).toHaveLength(1);

    const bonusSourceOrder = await prisma.order.create({
      data: {
        userId: members.bonusMember.id,
        packageId: starter.id,
        pricePaise: starter.pricePaise,
        gstRate: starter.gstRate,
      },
    });
    await prisma.ledgerEntry.create({
      data: {
        beneficiaryId: members.bonusMember.id,
        type: "PENDING_TEST_BONUS",
        amountPaise: 70_000,
        sourceOrderId: bonusSourceOrder.id,
        status: LedgerEntryStatus.PENDING,
      },
    });
    await expect(
      transferWithdrawToMain(members.bonusMember.id, 1, randomUUID()),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      requestWithdrawal(members.bonusMember.id, 50_000, randomUUID()),
    ).rejects.toMatchObject({ status: 409 });

    const bonusWallet = await prisma.wallet.upsert({
      where: { userId_type: { userId: members.bonusMember.id, type: WalletType.WITHDRAW } },
      create: { userId: members.bonusMember.id, type: WalletType.WITHDRAW },
      update: {},
    });
    await prisma.$transaction(async (transaction) => {
      await transaction.wallet.update({
        where: { id: bonusWallet.id },
        data: { balancePaise: { increment: 100_000 } },
      });
      await transaction.walletTransaction.create({
        data: {
          walletId: bonusWallet.id,
          direction: WalletDirection.CREDIT,
          amountPaise: 100_000,
          type: "AVAILABLE_BONUS_FIXTURE",
          referenceType: "test_fixture",
          referenceId: randomUUID().replaceAll("-", "").slice(0, 30),
          idempotencyKey: `wallet-test-credit:${randomUUID()}`,
        },
      });
    });
    const bonusSummary = await getWalletSummary(members.bonusMember.id);
    expect(bonusSummary.pendingBonusPaise).toBe(70_000);
    expect(bonusSummary.wallets.withdraw.balancePaise).toBe(100_000);
    await expect(
      requestWithdrawal(members.bonusMember.id, 49_900, randomUUID()),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      requestWithdrawal(members.bonusMember.id, 50_000, randomUUID()),
    ).resolves.toMatchObject({ amountPaise: 50_000, status: "requested" });

    const transferKeys = [randomUUID(), randomUUID()];
    const simultaneousTransfers = await Promise.allSettled([
      transferWithdrawToMain(members.bonusMember.id, 50_000, transferKeys[0]),
      transferWithdrawToMain(members.bonusMember.id, 50_000, transferKeys[1]),
    ]);
    expect(simultaneousTransfers.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(simultaneousTransfers.filter((result) => result.status === "rejected")).toHaveLength(1);
    const successfulTransferIndex = simultaneousTransfers.findIndex(
      (result) => result.status === "fulfilled",
    );
    await expect(
      transferWithdrawToMain(members.bonusMember.id, 50_000, transferKeys[successfulTransferIndex]),
    ).resolves.toMatchObject({ transferred: true });

    const wallets = await prisma.wallet.findMany({
      where: { userId: { in: createdUsers.map((user) => user.id) } },
      include: { transactions: true },
    });
    for (const wallet of wallets) {
      const reconciled = wallet.transactions.reduce(
        (balance, entry) =>
          balance +
          (entry.direction === WalletDirection.CREDIT ? entry.amountPaise : -entry.amountPaise),
        0,
      );
      expect(wallet.balancePaise).toBeGreaterThanOrEqual(0);
      expect(wallet.balancePaise).toBe(reconciled);
    }
    const immutableEntry = await prisma.walletTransaction.findFirstOrThrow({
      where: { wallet: { userId: members.payer.id } },
    });
    await expect(
      prisma.walletTransaction.update({
        where: { id: immutableEntry.id },
        data: { type: "ALTERED_TEST_ENTRY" },
      }),
    ).rejects.toThrow("Wallet transactions cannot be changed");
    await expect(
      prisma.walletTransaction.delete({ where: { id: immutableEntry.id } }),
    ).rejects.toThrow("Wallet transactions cannot be deleted");
    expect(wallets.filter((wallet) => wallet.userId === members.bonusMember.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: WalletType.MAIN, balancePaise: 50_000 }),
        expect.objectContaining({ type: WalletType.WITHDRAW, balancePaise: 0 }),
      ]),
    );
  });

  it("checks each activation level against every sponsor level and pays the sponsor, not the payer", async () => {
    const packages = await prisma.package.findMany({ orderBy: { level: "asc" } });
    const sponsors = [];
    for (let sponsorLevel = 0; sponsorLevel <= 4; sponsorLevel += 1) {
      const sponsor = await createMember(`Bonus matrix sponsor ${sponsorLevel}`);
      sponsors.push(sponsor);
      await prisma.user.update({
        where: { id: sponsor.id },
        data: {
          level: sponsorLevel,
          status: sponsorLevel === 0 ? UserStatus.INACTIVE : UserStatus.ACTIVE,
        },
      });
    }

    for (const [sponsorLevel, sponsor] of sponsors.entries()) {
      for (const targetLevel of [1, 2, 3, 4]) {
        const recipient = await createMember(
          `Bonus matrix recipient ${sponsorLevel}-${targetLevel}`,
          sponsor.id,
        );
        await prisma.user.update({
          where: { id: recipient.id },
          data: {
            level: targetLevel - 1,
            status: targetLevel === 1 ? UserStatus.INACTIVE : UserStatus.ACTIVE,
          },
        });
        const payer = await createMember(`Bonus matrix payer ${sponsorLevel}-${targetLevel}`);
        const targetPackage = packages.find(({ level }) => level === targetLevel);
        if (!targetPackage) throw new Error(`Missing package level ${targetLevel}`);
        await fundMainWallet(payer.id, targetPackage.pricePaise);

        const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
        const entries = await prisma.ledgerEntry.findMany({
          where: { sourceOrderId: activation.orderId },
          orderBy: { type: "asc" },
          select: { type: true, status: true, beneficiaryId: true, amountPaise: true },
        });
        const expectedTypes =
          targetLevel === 1
            ? ["STARTER"]
            : ["STARTER", ["", "INTERN", "EXPLORER", "MASTERY"][targetLevel - 1]!];
        expect(entries.map(({ type }) => type).sort()).toEqual(expectedTypes.sort());
        expect(entries.every(({ beneficiaryId }) => beneficiaryId === sponsor.id)).toBe(true);
        expect(entries.some(({ beneficiaryId }) => beneficiaryId === payer.id)).toBe(false);

        const amounts: Record<string, number> = {
          STARTER: 25_000,
          INTERN: 25_000,
          EXPLORER: 75_000,
          MASTERY: 225_000,
        };
        const thresholds: Record<string, number> = {
          STARTER: 1,
          INTERN: 2,
          EXPLORER: 3,
          MASTERY: 4,
        };
        for (const entry of entries) {
          const eligible = sponsorLevel >= 1 && sponsorLevel >= thresholds[entry.type]!;
          expect(entry.amountPaise).toBe(amounts[entry.type]);
          expect(entry.status).toBe(
            eligible
              ? targetLevel === 1
                ? LedgerEntryStatus.PENDING
                : LedgerEntryStatus.AVAILABLE
              : LedgerEntryStatus.WASHED_OUT,
          );
        }
      }
    }
  });

  it("keeps washed-out bonuses unpaid after sponsor eligibility changes and treats self-referrals normally", async () => {
    const [starter, intern] = await Promise.all([
      prisma.package.findUniqueOrThrow({ where: { level: 1 } }),
      prisma.package.findUniqueOrThrow({ where: { level: 2 } }),
    ]);
    const inactiveSponsor = await createMember("Inactive bonus sponsor");
    const recipient = await createMember("Washed-out bonus recipient", inactiveSponsor.id);
    const payer = await createMember("Washed-out bonus payer");
    await fundMainWallet(payer.id, starter.pricePaise + intern.pricePaise);

    const firstActivation = await activatePackage(payer.id, recipient.userId, randomUUID());
    const firstBonus = await prisma.ledgerEntry.findFirstOrThrow({
      where: { sourceOrderId: firstActivation.orderId, type: "STARTER" },
    });
    expect(firstBonus.status).toBe(LedgerEntryStatus.WASHED_OUT);

    await prisma.user.update({
      where: { id: inactiveSponsor.id },
      data: { status: UserStatus.ACTIVE, level: 4 },
    });
    const secondActivation = await activatePackage(payer.id, recipient.userId, randomUUID());
    expect(
      await prisma.ledgerEntry.findMany({
        where: { sourceOrderId: secondActivation.orderId, beneficiaryId: inactiveSponsor.id },
        select: { type: true, status: true },
      }),
    ).toEqual(
      expect.arrayContaining([
        { type: "STARTER", status: LedgerEntryStatus.AVAILABLE },
        { type: "INTERN", status: LedgerEntryStatus.AVAILABLE },
      ]),
    );
    expect(
      (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: firstBonus.id } })).status,
    ).toBe(LedgerEntryStatus.WASHED_OUT);
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: firstBonus.id },
      }),
    ).toBe(0);

    const selfReferral = await createMember("Self-referred bonus member");
    await prisma.user.update({
      where: { id: selfReferral.id },
      data: { sponsorId: selfReferral.id },
    });
    await fundMainWallet(selfReferral.id, starter.pricePaise);
    const selfActivation = await activatePackage(
      selfReferral.id,
      selfReferral.userId,
      randomUUID(),
    );
    await expect(
      prisma.ledgerEntry.findFirstOrThrow({
        where: {
          sourceOrderId: selfActivation.orderId,
          beneficiaryId: selfReferral.id,
          type: "STARTER",
          status: LedgerEntryStatus.PENDING,
        },
      }),
    ).resolves.toBeDefined();
    expect(
      await prisma.ledgerEntry.findFirstOrThrow({
        where: {
          sourceOrderId: selfActivation.orderId,
          beneficiaryId: selfReferral.id,
          type: "STARTER",
        },
        select: { qualifiedByOrderId: true },
      }),
    ).toEqual({ qualifiedByOrderId: selfActivation.orderId });
  });

  it("releases bonuses only after 24 hours, excludes pending funds, and protects the idempotent cron", async () => {
    const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
    const sponsor = await createMember("Timed bonus sponsor");
    await prisma.user.update({
      where: { id: sponsor.id },
      data: { level: 1, status: UserStatus.ACTIVE },
    });
    const recipient = await createMember("Timed bonus recipient", sponsor.id);
    const payer = await createMember("Timed bonus payer");
    const activationKey = randomUUID();
    await fundMainWallet(payer.id, starter.pricePaise);

    const activation = await activatePackage(payer.id, recipient.userId, activationKey);
    const replay = await activatePackage(payer.id, recipient.userId, activationKey);
    expect(replay).toMatchObject({ orderId: activation.orderId, replayed: true });
    const pending = await prisma.ledgerEntry.findFirstOrThrow({
      where: { sourceOrderId: activation.orderId, type: "STARTER" },
    });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: activation.orderId } });
    expect(pending.status).toBe(LedgerEntryStatus.PENDING);
    expect(pending.availableAt).not.toBeNull();
    expect(pending.availableAt!.getTime()).toBeGreaterThanOrEqual(
      order.activatedAt!.getTime() + 24 * 60 * 60 * 1000,
    );
    expect(pending.availableAt!.getTime()).toBeLessThan(
      order.activatedAt!.getTime() + 24 * 60 * 60 * 1000 + 5_000,
    );

    const pendingSummary = await getWalletSummary(sponsor.id);
    expect(pendingSummary.pendingBonusPaise).toBe(25_000);
    expect(pendingSummary.availableBonusPaise).toBe(0);
    expect(pendingSummary.wallets.withdraw.balancePaise).toBe(0);
    expect(pendingSummary.bonusEntries).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: pending.id, status: "PENDING" })]),
    );
    await expect(requestWithdrawal(sponsor.id, 50_000, randomUUID())).rejects.toMatchObject({
      status: 409,
    });
    await expect(transferWithdrawToMain(sponsor.id, 1, randomUUID())).rejects.toMatchObject({
      status: 400,
    });
    await expect(activatePackage(sponsor.id, recipient.userId, randomUUID())).rejects.toMatchObject(
      {
        status: 409,
      },
    );

    await releaseDueBonuses(new Date(pending.availableAt!.getTime() - 1));
    expect((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe(
      LedgerEntryStatus.PENDING,
    );
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: pending.id },
      }),
    ).toBe(0);
    expect(await releaseDueBonuses(pending.availableAt!)).toBe(1);
    expect(await releaseDueBonuses(new Date(Date.now() + 60_000))).toBe(0);
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: pending.id },
      }),
    ).toBe(1);

    const cronSponsor = await createMember("Cron bonus sponsor");
    await prisma.user.update({
      where: { id: cronSponsor.id },
      data: { level: 1, status: UserStatus.ACTIVE },
    });
    const cronRecipient = await createMember("Cron bonus recipient", cronSponsor.id);
    const cronPayer = await createMember("Cron bonus payer");
    await fundMainWallet(cronPayer.id, starter.pricePaise);
    const cronActivation = await activatePackage(cronPayer.id, cronRecipient.userId, randomUUID());
    const cronBonus = await prisma.ledgerEntry.findFirstOrThrow({
      where: { sourceOrderId: cronActivation.orderId, type: "STARTER" },
    });
    const cronJob = await prisma.job.findUniqueOrThrow({
      where: { uniqueKey: `bonus:release:${cronBonus.id}` },
    });
    const past = new Date(Date.now() - 1_000);
    await prisma.ledgerEntry.update({
      where: { id: cronBonus.id },
      data: { availableAt: past },
    });
    await prisma.job.update({ where: { id: cronJob.id }, data: { runAt: past } });
    await prisma.order.update({
      where: { id: cronActivation.orderId },
      data: { refundEligibleUntil: past },
    });

    expect((await fetch(`${baseUrl}/jobs/release-bonuses`, { method: "POST" })).status).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/jobs/release-bonuses`, {
          method: "POST",
          headers: { Authorization: "Bearer invalid-cron-secret" },
        })
      ).status,
    ).toBe(401);
    const cronResponse = await fetch(`${baseUrl}/jobs/release-bonuses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    expect(cronResponse.status).toBe(200);
    expect(await cronResponse.json()).toEqual({ released: 1 });
    const repeatedCronResponse = await fetch(`${baseUrl}/jobs/release-bonuses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    expect(repeatedCronResponse.status).toBe(200);
    expect(await repeatedCronResponse.json()).toEqual({ released: 0 });
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: cronBonus.id },
      }),
    ).toBe(1);
    const releasedSummary = await getWalletSummary(cronSponsor.id);
    expect(releasedSummary.availableBonusPaise).toBe(25_000);
    expect(releasedSummary.pendingBonusPaise).toBe(0);
    expect(releasedSummary.bonusEntries).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: cronBonus.id, status: "AVAILABLE" })]),
    );
  });

  it("does nothing when the warning is cancelled and releases only the confirmed package once", async () => {
    const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
    const sponsor = await createMember("Confirmed access sponsor");
    await prisma.user.update({
      where: { id: sponsor.id },
      data: { level: 4, status: UserStatus.ACTIVE },
    });
    const recipientA = await createMember("Confirmed access member A", sponsor.id);
    const recipientB = await createMember("Confirmed access member B", sponsor.id);
    const payerA = await createMember("Confirmed access payer A");
    const payerB = await createMember("Confirmed access payer B");
    await Promise.all([
      fundMainWallet(payerA.id, starter.pricePaise),
      fundMainWallet(payerB.id, starter.pricePaise),
    ]);
    const [activationA, activationB] = await Promise.all([
      activatePackage(payerA.id, recipientA.userId, randomUUID()),
      activatePackage(payerB.id, recipientB.userId, randomUUID()),
    ]);
    const ebookId = await createAssignedContent(ContentType.EBOOK, 1);

    const cancelled = await requestLibraryConfirmation(recipientA.id, ebookId, false);
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ requiresConfirmation: true });
    expect(
      await prisma.order.findUniqueOrThrow({ where: { id: activationA.orderId } }),
    ).toMatchObject({ refundClosedAt: null });
    expect(
      await prisma.contentAccess.count({
        where: { userId: recipientA.id, orderId: activationA.orderId },
      }),
    ).toBe(0);
    const pendingBeforeConfirmation = await prisma.ledgerEntry.findMany({
      where: { sourceOrderId: activationA.orderId },
    });
    expect(pendingBeforeConfirmation).toHaveLength(1);
    expect(pendingBeforeConfirmation[0].status).toBe(LedgerEntryStatus.PENDING);
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: pendingBeforeConfirmation[0].id },
      }),
    ).toBe(0);

    const [confirmA, confirmB] = await Promise.all([
      requestLibraryConfirmation(recipientA.id, ebookId, true),
      requestLibraryConfirmation(recipientA.id, ebookId, true),
    ]);
    expect(confirmA.status).toBe(200);
    expect(confirmB.status).toBe(200);
    expect(await confirmA.json()).toMatchObject({ requiresConfirmation: false });
    expect(await confirmB.json()).toMatchObject({ requiresConfirmation: false });
    expect(
      await prisma.matrixNode.findUnique({
        where: { tier_userId: { tier: 1, userId: recipientA.id } },
      }),
    ).not.toBeNull();
    expect(
      await prisma.matrixNode.findUnique({
        where: { tier_userId: { tier: 1, userId: recipientB.id } },
      }),
    ).toBeNull();
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: activationA.orderId } })).refundClosedAt,
    ).toBeInstanceOf(Date);
    expect(
      await prisma.contentAccess.count({
        where: { userId: recipientA.id, orderId: activationA.orderId },
      }),
    ).toBe(1);

    const [bonusA, bonusB] = await Promise.all([
      prisma.ledgerEntry.findMany({ where: { sourceOrderId: activationA.orderId } }),
      prisma.ledgerEntry.findMany({ where: { sourceOrderId: activationB.orderId } }),
    ]);
    expect(bonusA).toHaveLength(1);
    expect(bonusA[0].status).toBe(LedgerEntryStatus.AVAILABLE);
    expect(bonusB).toHaveLength(1);
    expect(bonusB[0].status).toBe(LedgerEntryStatus.PENDING);
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: bonusA[0].id },
      }),
    ).toBe(1);
  });

  it("releases a package bonus on confirmed first video access", async () => {
    const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
    const sponsor = await createMember("Video access sponsor");
    await prisma.user.update({
      where: { id: sponsor.id },
      data: { level: 2, status: UserStatus.ACTIVE },
    });
    const recipient = await createMember("Video access member", sponsor.id);
    const payer = await createMember("Video access payer");
    await fundMainWallet(payer.id, starter.pricePaise);
    const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
    const videoId = await createAssignedContent(ContentType.VIDEO, 1);

    const response = await requestLibraryConfirmation(recipient.id, videoId, true);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      requiresConfirmation: false,
      link: expect.stringContaining(`/videos/${videoId}?token=`),
    });
    const bonus = await prisma.ledgerEntry.findFirstOrThrow({
      where: { sourceOrderId: activation.orderId, type: "STARTER" },
    });
    expect(bonus.status).toBe(LedgerEntryStatus.AVAILABLE);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: activation.orderId } })).refundClosedAt,
    ).toBeInstanceOf(Date);
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: bonus.id },
      }),
    ).toBe(1);
  });

  it("closes the prior Starter right on upgrade and releases non-Starter bonuses immediately", async () => {
    const [starter, intern] = await Promise.all([
      prisma.package.findUniqueOrThrow({ where: { level: 1 } }),
      prisma.package.findUniqueOrThrow({ where: { level: 2 } }),
    ]);
    const sponsor = await createMember("Upgrade release sponsor");
    await prisma.user.update({
      where: { id: sponsor.id },
      data: { level: 4, status: UserStatus.ACTIVE },
    });
    const recipient = await createMember("Upgrade release member", sponsor.id);
    const payer = await createMember("Upgrade release payer");
    await fundMainWallet(payer.id, starter.pricePaise + intern.pricePaise);

    const starterActivation = await activatePackage(payer.id, recipient.userId, randomUUID());
    const starterBonus = await prisma.ledgerEntry.findFirstOrThrow({
      where: { sourceOrderId: starterActivation.orderId, type: "STARTER" },
    });
    const internActivation = await activatePackage(payer.id, recipient.userId, randomUUID());
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: starterActivation.orderId } }))
        .refundClosedAt,
    ).toBeInstanceOf(Date);
    expect(
      (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: starterBonus.id } })).status,
    ).toBe(LedgerEntryStatus.AVAILABLE);

    const upgradedBonuses = await prisma.ledgerEntry.findMany({
      where: { sourceOrderId: internActivation.orderId },
      orderBy: { type: "asc" },
    });
    expect(upgradedBonuses.map(({ type, status }) => [type, status])).toEqual([
      ["INTERN", LedgerEntryStatus.AVAILABLE],
      ["STARTER", LedgerEntryStatus.AVAILABLE],
    ]);
    const ebookId = await createAssignedContent(ContentType.EBOOK, 2);
    const accessResponse = await requestLibraryConfirmation(recipient.id, ebookId, true);
    expect(accessResponse.status).toBe(200);
    expect(await accessResponse.json()).toMatchObject({ requiresConfirmation: false });
    expect(
      await prisma.ledgerEntry.findMany({
        where: { sourceOrderId: internActivation.orderId },
        select: { type: true, status: true },
        orderBy: { type: "asc" },
      }),
    ).toEqual([
      { type: "INTERN", status: LedgerEntryStatus.AVAILABLE },
      { type: "STARTER", status: LedgerEntryStatus.AVAILABLE },
    ]);
    for (const bonus of [...upgradedBonuses, starterBonus]) {
      expect(
        await prisma.walletTransaction.count({
          where: { referenceType: "ledger_entry", referenceId: bonus.id },
        }),
      ).toBe(1);
    }
  });

  it("releases once when confirmed video access races with the due cron job", async () => {
    const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
    const sponsor = await createMember("Racing release sponsor");
    await prisma.user.update({
      where: { id: sponsor.id },
      data: { level: 1, status: UserStatus.ACTIVE },
    });
    const recipient = await createMember("Racing release member", sponsor.id);
    const payer = await createMember("Racing release payer");
    await fundMainWallet(payer.id, starter.pricePaise);
    const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
    const videoId = await createAssignedContent(ContentType.VIDEO, 1);
    const bonus = await prisma.ledgerEntry.findFirstOrThrow({
      where: { sourceOrderId: activation.orderId, type: "STARTER" },
    });
    const releaseJob = await prisma.job.findUniqueOrThrow({
      where: { uniqueKey: `bonus:release:${bonus.id}` },
    });
    const dueAt = new Date(Date.now() - 1_000);
    await prisma.ledgerEntry.update({ where: { id: bonus.id }, data: { availableAt: dueAt } });
    await prisma.job.update({ where: { id: releaseJob.id }, data: { runAt: dueAt } });

    const [accessResponse, cronResponse] = await Promise.all([
      requestLibraryConfirmation(recipient.id, videoId, true),
      fetch(`${baseUrl}/jobs/release-bonuses`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cronSecret}` },
      }),
    ]);
    expect(accessResponse.status).toBe(200);
    expect(cronResponse.status).toBe(200);
    expect(await cronResponse.json()).toMatchObject({ released: expect.any(Number) });
    expect((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status).toBe(
      LedgerEntryStatus.AVAILABLE,
    );
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: bonus.id },
      }),
    ).toBe(1);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: activation.orderId } })).refundClosedAt,
    ).toBeInstanceOf(Date);
  });

  it("never releases washed-out bonuses when content access closes the refund right", async () => {
    const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
    const inactiveSponsor = await createMember("Washed-out access sponsor");
    const recipient = await createMember("Washed-out access member", inactiveSponsor.id);
    const payer = await createMember("Washed-out access payer");
    await fundMainWallet(payer.id, starter.pricePaise);
    const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
    const bonus = await prisma.ledgerEntry.findFirstOrThrow({
      where: { sourceOrderId: activation.orderId, type: "STARTER" },
    });
    expect(bonus.status).toBe(LedgerEntryStatus.WASHED_OUT);
    const ebookId = await createAssignedContent(ContentType.EBOOK, 1);

    const response = await requestLibraryConfirmation(recipient.id, ebookId, true);
    expect(response.status).toBe(200);
    expect((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status).toBe(
      LedgerEntryStatus.WASHED_OUT,
    );
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: bonus.id },
      }),
    ).toBe(0);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: activation.orderId } })).refundClosedAt,
    ).toBeInstanceOf(Date);
  });

  it("never releases a cancelled bonus through content access or cron", async () => {
    const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
    const sponsor = await createMember("Cancelled bonus sponsor");
    await prisma.user.update({
      where: { id: sponsor.id },
      data: { level: 4, status: UserStatus.ACTIVE },
    });
    const recipient = await createMember("Cancelled bonus member", sponsor.id);
    const payer = await createMember("Cancelled bonus payer");
    await fundMainWallet(payer.id, starter.pricePaise);
    const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
    const bonus = await prisma.ledgerEntry.findFirstOrThrow({
      where: { sourceOrderId: activation.orderId, type: "STARTER" },
    });
    const releaseJob = await prisma.job.findUniqueOrThrow({
      where: { uniqueKey: `bonus:release:${bonus.id}` },
    });
    const past = new Date(Date.now() - 1_000);
    await prisma.ledgerEntry.update({
      where: { id: bonus.id },
      data: { status: LedgerEntryStatus.CANCELLED, availableAt: past },
    });
    await prisma.job.update({ where: { id: releaseJob.id }, data: { runAt: past } });
    const ebookId = await createAssignedContent(ContentType.EBOOK, 1);

    expect((await requestLibraryConfirmation(recipient.id, ebookId, true)).status).toBe(200);
    const cronResponse = await fetch(`${baseUrl}/jobs/release-bonuses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    expect(cronResponse.status).toBe(200);
    expect((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status).toBe(
      LedgerEntryStatus.CANCELLED,
    );
    expect(
      await prisma.walletTransaction.count({
        where: { referenceType: "ledger_entry", referenceId: bonus.id },
      }),
    ).toBe(0);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: releaseJob.id } })).status).toBe(
      "COMPLETED",
    );
  });

  describe("Part 9 package refund requests and admin decisions", () => {
    it("accepts a third-party-paid Starter refund with a credit note and cancels its pending bonus", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const sponsor = await createMember("Accepted refund bonus sponsor");
      await prisma.user.update({
        where: { id: sponsor.id },
        data: { level: 1, status: UserStatus.ACTIVE },
      });
      const member = await createMember("Third-party refund recipient", sponsor.id);
      const payer = await createMember("Third-party refund payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, member.userId, randomUUID());
      const bonus = await prisma.ledgerEntry.findFirstOrThrow({
        where: { sourceOrderId: activation.orderId, beneficiaryId: sponsor.id, type: "STARTER" },
      });
      const bonusJob = await prisma.job.findUniqueOrThrow({
        where: { uniqueKey: `bonus:release:${bonus.id}` },
      });
      const invoiceJob = await prisma.job.findUniqueOrThrow({
        where: { uniqueKey: `invoice:generate:${activation.orderId}` },
      });
      const payerEmail = (
        await prisma.user.findUniqueOrThrow({ where: { id: payer.id }, select: { email: true } })
      ).email;

      const requestResponse = await requestRefund(member.id, activation.orderId);
      expect(requestResponse.status).toBe(202);
      const { refundId } = (await requestResponse.json()) as { refundId: string };
      expect(
        await prisma.wallet.findUnique({
          where: { userId_type: { userId: member.id, type: WalletType.WITHDRAW } },
        }),
      ).toBeNull();

      const acceptResponse = await decideRefund(refundId, "accept");
      expect(acceptResponse.status).toBe(200);
      expect((await acceptResponse.json()).status).toBe("completed");
      const refund = await prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
      const netRefundPaise = starter.pricePaise - starter.refundFeePaise;
      expect(refund).toMatchObject({
        orderId: activation.orderId,
        paymentId: null,
        amountPaise: netRefundPaise,
        payerNotifiedAt: expect.any(Date),
      });
      expect(
        await prisma.wallet.findUniqueOrThrow({
          where: { userId_type: { userId: member.id, type: WalletType.WITHDRAW } },
        }),
      ).toMatchObject({ balancePaise: netRefundPaise });
      expect(
        await prisma.wallet.findUnique({
          where: { userId_type: { userId: member.id, type: WalletType.MAIN } },
        }),
      ).toBeNull();
      expect(
        await prisma.wallet.findUniqueOrThrow({
          where: { userId_type: { userId: payer.id, type: WalletType.MAIN } },
        }),
      ).toMatchObject({ balancePaise: 0 });
      expect(
        await prisma.order.findUniqueOrThrow({ where: { id: activation.orderId } }),
      ).toMatchObject({ status: "refunded", refundClosedAt: expect.any(Date) });
      expect(await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
        level: 0,
        status: UserStatus.INACTIVE,
      });
      expect(await prisma.creditNote.findUniqueOrThrow({ where: { refundId } })).toMatchObject({
        creditNoteNo: `CN-${activation.orderId}`,
        recipientUserId: member.id,
        recipientName: "Third-party refund recipient",
        amountPaise: netRefundPaise,
        feePaise: starter.refundFeePaise,
        gstRate: starter.gstRate,
      });
      expect((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status).toBe(
        LedgerEntryStatus.CANCELLED,
      );
      expect((await prisma.job.findUniqueOrThrow({ where: { id: bonusJob.id } })).status).toBe(
        JobStatus.CANCELLED,
      );
      expect((await prisma.job.findUniqueOrThrow({ where: { id: invoiceJob.id } })).status).toBe(
        JobStatus.CANCELLED,
      );
      expect(
        await prisma.walletTransaction.count({
          where: {
            wallet: { userId: member.id, type: WalletType.WITHDRAW },
            referenceType: "refund",
            referenceId: refundId,
            direction: WalletDirection.CREDIT,
            amountPaise: netRefundPaise,
          },
        }),
      ).toBe(1);
      expect(
        await prisma.auditLog.findFirst({
          where: { entityType: "refund", entityId: refundId, actorAdminId: adminId },
        }),
      ).not.toBeNull();
      expect(jest.mocked(sendEmail)).toHaveBeenCalledWith(
        expect.objectContaining({ to: payerEmail }),
      );

      const memberHistory = await fetch(`${baseUrl}/api/refunds`, {
        headers: memberAccessHeaders(member.id),
      });
      expect(await memberHistory.json()).toMatchObject({
        refunds: [{ id: refundId, creditNote: { creditNoteNo: `CN-${activation.orderId}` } }],
      });
    });

    it("allows a self-paid member to buy Starter again after an accepted refund", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const member = await createMember("Refund repurchase member");
      await fundMainWallet(member.id, starter.pricePaise);
      const firstActivation = await activatePackage(member.id, member.userId, randomUUID());
      const requestResponse = await requestRefund(member.id, firstActivation.orderId);
      expect(requestResponse.status).toBe(202);
      const { refundId } = (await requestResponse.json()) as { refundId: string };

      expect((await decideRefund(refundId, "accept")).status).toBe(200);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
        level: 0,
        status: UserStatus.INACTIVE,
      });

      await fundMainWallet(member.id, starter.pricePaise);
      const secondActivation = await activatePackage(member.id, member.userId, randomUUID());
      expect(secondActivation.package.level).toBe(1);
      expect(secondActivation.orderId).not.toBe(firstActivation.orderId);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
        level: 1,
        status: UserStatus.ACTIVE,
      });
    });

    it("allows only Starter refunds and releases non-Starter activation bonuses immediately", async () => {
      const packages = await prisma.package.findMany({ orderBy: { level: "asc" } });
      const expectedFees = [9_900, 0, 0, 0];
      expect(packages.map(({ refundFeePaise }) => refundFeePaise)).toEqual(expectedFees);

      for (const [index, packageItem] of packages.entries()) {
        const sponsor = await createMember(`Refund fee sponsor ${index + 1}`);
        await prisma.user.update({
          where: { id: sponsor.id },
          data: { level: 4, status: UserStatus.ACTIVE },
        });
        const recipient = await createMember(`Refund fee recipient ${index + 1}`, sponsor.id);
        const payer = await createMember(`Refund fee payer ${index + 1}`);
        const totalPrice = packages
          .slice(0, index + 1)
          .reduce((total, item) => total + item.pricePaise, 0);
        await fundMainWallet(payer.id, totalPrice);
        let activation: Awaited<ReturnType<typeof activatePackage>> | undefined;
        for (let level = 0; level <= index; level += 1) {
          activation = await activatePackage(payer.id, recipient.userId, randomUUID());
        }
        if (!activation) throw new Error("Refund package activation was not created");

        const order = await prisma.order.findUniqueOrThrow({ where: { id: activation.orderId } });
        expect(order.refundFeePaise).toBe(expectedFees[index]);
        const activationBonuses = await prisma.ledgerEntry.findMany({
          where: { sourceOrderId: activation.orderId, beneficiaryId: sponsor.id },
        });
        expect(activationBonuses.find((bonus) => bonus.type === "STARTER")?.amountPaise).toBe(
          25_000,
        );
        if (index === 0) {
          expect(
            activationBonuses.every((bonus) => bonus.status === LedgerEntryStatus.PENDING),
          ).toBe(true);
          const requestKey = randomUUID();
          const requestResponse = await requestRefund(recipient.id, activation.orderId, requestKey);
          expect(requestResponse.status).toBe(202);
          const request = (await requestResponse.json()) as {
            refundId: string;
            amountPaise: number;
            feePaise: number;
            status: string;
          };
          expect(request).toMatchObject({
            amountPaise: 50_000,
            feePaise: 9_900,
            status: "requested",
          });
          const requestReplayResponse = await requestRefund(
            recipient.id,
            activation.orderId,
            requestKey,
          );
          expect(requestReplayResponse.status).toBe(200);
          expect((await requestReplayResponse.json()).refundId).toBe(request.refundId);

          const acceptResponse = await decideRefund(request.refundId, "accept");
          expect(acceptResponse.status).toBe(200);
          expect((await acceptResponse.json()).amountPaise).toBe(50_000);
          expect(
            await prisma.wallet.findUniqueOrThrow({
              where: { userId_type: { userId: recipient.id, type: WalletType.WITHDRAW } },
            }),
          ).toMatchObject({ balancePaise: 50_000 });
          await requestWithdrawal(recipient.id, 50_000, randomUUID());
          expect(await prisma.withdrawalRequest.count({ where: { userId: recipient.id } })).toBe(1);
        } else {
          expect(
            activationBonuses.length > 0 &&
              activationBonuses.every((bonus) => bonus.status === LedgerEntryStatus.AVAILABLE),
          ).toBe(true);
          expect(
            await prisma.matrixNode.findUnique({
              where: {
                tier_userId: { tier: packageItem.level, userId: recipient.id },
              },
            }),
          ).not.toBeNull();
          expect((await requestRefund(recipient.id, activation.orderId)).status).toBe(409);
          expect(await prisma.refund.count({ where: { orderId: activation.orderId } })).toBe(0);
          const summary = await fetch(`${baseUrl}/api/refunds`, {
            headers: memberAccessHeaders(recipient.id),
          });
          expect(await summary.json()).toMatchObject({ eligibleOrder: null });
          const contentId = await createAssignedContent(ContentType.EBOOK, packageItem.level);
          const access = await requestLibraryConfirmation(recipient.id, contentId, false);
          expect(access.status).toBe(200);
          expect(await access.json()).toMatchObject({ requiresConfirmation: false });
          const legacyRequest = await prisma.refund.create({
            data: {
              id: randomUUID().replaceAll("-", "").slice(0, 30),
              orderId: activation.orderId,
              openUserId: recipient.id,
              amountPaise: packageItem.pricePaise,
              feePaise: 0,
              status: "requested",
              idempotencyKey: `legacy-nonstarter:${randomUUID()}`,
            },
            select: { id: true },
          });
          expect((await decideRefund(legacyRequest.id, "accept")).status).toBe(409);
          expect((await decideRefund(legacyRequest.id, "decline", "Not refundable")).status).toBe(
            409,
          );
        }
      }
    });

    it("keeps a pending request active, blocks content and upgrades, and holds both related bonuses", async () => {
      const [starter, intern] = await Promise.all([
        prisma.package.findUniqueOrThrow({ where: { level: 1 } }),
        prisma.package.findUniqueOrThrow({ where: { level: 2 } }),
      ]);
      const member = await createMember("Refund hold self-referral");
      await prisma.user.update({ where: { id: member.id }, data: { sponsorId: member.id } });
      await fundMainWallet(member.id, starter.pricePaise);
      const ownActivation = await activatePackage(member.id, member.userId, randomUUID());

      const downline = await createMember("Refund hold downline", member.id);
      const payer = await createMember("Refund hold downline payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const downlineActivation = await activatePackage(payer.id, downline.userId, randomUUID());
      const relatedBonuses = await prisma.ledgerEntry.findMany({
        where: {
          beneficiaryId: member.id,
          qualifiedByOrderId: ownActivation.orderId,
          status: LedgerEntryStatus.PENDING,
        },
        select: { id: true, sourceOrderId: true },
      });
      expect(relatedBonuses).toHaveLength(2);
      expect(relatedBonuses.map(({ sourceOrderId }) => sourceOrderId)).toEqual(
        expect.arrayContaining([ownActivation.orderId, downlineActivation.orderId]),
      );

      const requestResponse = await requestRefund(member.id, ownActivation.orderId);
      expect(requestResponse.status).toBe(202);
      const { refundId } = (await requestResponse.json()) as { refundId: string };
      expect(await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
        level: 1,
        status: UserStatus.ACTIVE,
      });

      await fundMainWallet(member.id, intern.pricePaise);
      await expect(activatePackage(member.id, member.userId, randomUUID())).rejects.toMatchObject({
        status: 409,
      });
      const ebookId = await createAssignedContent(ContentType.EBOOK, 1);
      expect((await requestLibraryConfirmation(member.id, ebookId, true)).status).toBe(404);
      await expect(requestWithdrawal(member.id, 50_000, randomUUID())).rejects.toMatchObject({
        status: 409,
      });

      const dueAt = new Date(Date.now() + 1_000);
      for (const bonus of relatedBonuses) {
        await prisma.ledgerEntry.update({
          where: { id: bonus.id },
          data: { availableAt: new Date(Date.now() - 1_000) },
        });
        await prisma.job.update({
          where: { uniqueKey: `bonus:release:${bonus.id}` },
          data: { runAt: new Date(Date.now() - 1_000) },
        });
      }
      await prisma.order.updateMany({
        where: { id: { in: [ownActivation.orderId, downlineActivation.orderId] } },
        data: { refundEligibleUntil: new Date(Date.now() - 1_000) },
      });
      expect(await releaseDueBonuses(dueAt, 100)).toBe(0);
      for (const bonus of relatedBonuses) {
        expect(
          (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status,
        ).toBe(LedgerEntryStatus.PENDING);
      }
      expect(
        await prisma.walletTransaction.count({
          where: {
            wallet: { userId: member.id, type: WalletType.WITHDRAW },
            referenceType: "ledger_entry",
            referenceId: { in: relatedBonuses.map(({ id }) => id) },
          },
        }),
      ).toBe(0);

      const [acceptResponse, releaseCount] = await Promise.all([
        decideRefund(refundId, "accept"),
        releaseDueBonuses(dueAt, 100),
      ]);
      expect(acceptResponse.status).toBe(200);
      expect(releaseCount).toBe(0);
      for (const bonus of relatedBonuses) {
        expect(
          (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status,
        ).toBe(LedgerEntryStatus.CANCELLED);
        expect(
          (
            await prisma.job.findUniqueOrThrow({
              where: { uniqueKey: `bonus:release:${bonus.id}` },
            })
          ).status,
        ).toBe(JobStatus.CANCELLED);
      }
    });

    it("releases a due qualifying bonus before rejecting a request when cron has not run", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const sponsor = await createMember("Due sponsor bonus refund member");
      await fundMainWallet(sponsor.id, starter.pricePaise);
      const sponsorActivation = await activatePackage(sponsor.id, sponsor.userId, randomUUID());
      const recipient = await createMember("Due sponsor bonus recipient", sponsor.id);
      const payer = await createMember("Due sponsor bonus payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const recipientActivation = await activatePackage(payer.id, recipient.userId, randomUUID());
      const bonus = await prisma.ledgerEntry.findFirstOrThrow({
        where: {
          sourceOrderId: recipientActivation.orderId,
          beneficiaryId: sponsor.id,
          type: "STARTER",
        },
      });
      const deadline = new Date(Date.now() - 1_000);
      await prisma.order.update({
        where: { id: recipientActivation.orderId },
        data: { refundEligibleUntil: deadline },
      });
      await prisma.ledgerEntry.update({
        where: { id: bonus.id },
        data: { availableAt: deadline },
      });
      await prisma.job.update({
        where: { uniqueKey: `bonus:release:${bonus.id}` },
        data: { runAt: deadline },
      });

      expect((await requestRefund(sponsor.id, sponsorActivation.orderId)).status).toBe(409);
      expect((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status).toBe(
        LedgerEntryStatus.AVAILABLE,
      );
      expect(
        await prisma.walletTransaction.count({
          where: { referenceType: "ledger_entry", referenceId: bonus.id },
        }),
      ).toBe(1);
      expect(
        await prisma.refund.findFirst({ where: { orderId: sponsorActivation.orderId } }),
      ).toBeNull();
    });

    it("accepts requests just before the deadline and rejects those just after it", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const before = await createMember("Before deadline refund member");
      const beforePayer = await createMember("Before deadline refund payer");
      await fundMainWallet(beforePayer.id, starter.pricePaise);
      const beforeActivation = await activatePackage(beforePayer.id, before.userId, randomUUID());
      await prisma.order.update({
        where: { id: beforeActivation.orderId },
        data: { refundEligibleUntil: new Date(Date.now() + 60_000) },
      });
      expect((await requestRefund(before.id, beforeActivation.orderId)).status).toBe(202);

      const after = await createMember("After deadline refund member");
      const afterPayer = await createMember("After deadline refund payer");
      await fundMainWallet(afterPayer.id, starter.pricePaise);
      const afterActivation = await activatePackage(afterPayer.id, after.userId, randomUUID());
      await prisma.order.update({
        where: { id: afterActivation.orderId },
        data: { refundEligibleUntil: new Date(Date.now() - 1) },
      });
      expect((await requestRefund(after.id, afterActivation.orderId)).status).toBe(409);
    });

    it("restores package access after an admin decline", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const member = await createMember("Declined refund access member");
      const payer = await createMember("Declined refund access payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, member.userId, randomUUID());
      const requestResponse = await requestRefund(member.id, activation.orderId);
      expect(requestResponse.status).toBe(202);
      const { refundId } = (await requestResponse.json()) as { refundId: string };
      expect((await decideRefund(refundId, "decline", "Access remains valid")).status).toBe(200);

      const ebookId = await createAssignedContent(ContentType.EBOOK, 1);
      expect((await requestLibraryConfirmation(member.id, ebookId, true)).status).toBe(200);
      expect(
        await prisma.contentAccess.count({
          where: { orderId: activation.orderId, userId: member.id },
        }),
      ).toBe(1);
    });

    it("declines with a reason, enforces the two-hour wait, and extends a late refund window", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const member = await createMember("Refund decline member");
      const payer = await createMember("Refund decline payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, member.userId, randomUUID());
      await prisma.order.update({
        where: { id: activation.orderId },
        data: { refundEligibleUntil: new Date(Date.now() + 60_000) },
      });
      const requestResponse = await requestRefund(member.id, activation.orderId);
      expect(requestResponse.status).toBe(202);
      const request = (await requestResponse.json()) as { refundId: string };

      const emptyReason = await decideRefund(request.refundId, "decline", "   ");
      expect(emptyReason.status).toBe(400);
      const declineResponse = await decideRefund(request.refundId, "decline", "Needs review");
      expect(declineResponse.status).toBe(200);
      const declined = (await declineResponse.json()) as {
        status: string;
        declineCount: number;
        retryAvailableAt: string;
        refundEligibleUntil: string;
      };
      expect(declined).toMatchObject({ status: "declined", declineCount: 1 });
      expect(new Date(declined.retryAvailableAt).getTime() - Date.now()).toBeGreaterThan(
        REFUND_RETRY_WAIT_MS - 5_000,
      );
      expect(
        new Date(declined.refundEligibleUntil).getTime() -
          new Date(declined.retryAvailableAt).getTime(),
      ).toBeGreaterThanOrEqual(REFUND_RETRY_EXTENSION_MS);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
        level: 1,
        status: UserStatus.ACTIVE,
      });
      expect(
        await prisma.wallet.findUnique({
          where: { userId_type: { userId: member.id, type: WalletType.WITHDRAW } },
        }),
      ).toBeNull();
      expect(jest.mocked(sendEmail)).toHaveBeenCalledWith(
        expect.objectContaining({ subject: "Learn 2 Trades package refund declined" }),
      );
      const ebookId = await createAssignedContent(ContentType.EBOOK, 1);
      expect(
        await (await requestLibraryConfirmation(member.id, ebookId, false)).json(),
      ).toMatchObject({ requiresConfirmation: true });

      const tooSoonResponse = await requestRefund(member.id, activation.orderId, randomUUID());
      expect(tooSoonResponse.status).toBe(409);
      const declinedRecord = await prisma.refund.findUniqueOrThrow({
        where: { id: request.refundId },
      });
      await prisma.refund.update({
        where: { id: declinedRecord.id },
        data: { declinedAt: new Date(Date.now() - REFUND_RETRY_WAIT_MS - 1_000) },
      });
      const eligibleSummary = await fetch(`${baseUrl}/api/refunds`, {
        headers: memberAccessHeaders(member.id),
      });
      expect((await eligibleSummary.json()).eligibleOrder.canRequest).toBe(true);
      expect((await requestRefund(member.id, activation.orderId, randomUUID())).status).toBe(202);
    });

    it("allows only acceptance after three declines and serializes simultaneous acceptance and decline", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const member = await createMember("Three decline member");
      const payer = await createMember("Three decline payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, member.userId, randomUUID());

      for (let declineCount = 1; declineCount <= 3; declineCount += 1) {
        const requestResponse = await requestRefund(member.id, activation.orderId, randomUUID());
        expect(requestResponse.status).toBe(202);
        const { refundId } = (await requestResponse.json()) as { refundId: string };
        if (declineCount < 3) {
          expect((await decideRefund(refundId, "decline", `Reason ${declineCount}`)).status).toBe(
            200,
          );
          await prisma.refund.update({
            where: { id: refundId },
            data: { declinedAt: new Date(Date.now() - REFUND_RETRY_WAIT_MS - 1_000) },
          });
        } else {
          expect((await decideRefund(refundId, "decline", "Third decline")).status).toBe(200);
          await prisma.refund.update({
            where: { id: refundId },
            data: { declinedAt: new Date(Date.now() - REFUND_RETRY_WAIT_MS - 1_000) },
          });
        }
      }
      const finalRequest = await requestRefund(member.id, activation.orderId, randomUUID());
      expect(finalRequest.status).toBe(202);
      const { refundId: finalRefundId } = (await finalRequest.json()) as { refundId: string };
      expect((await decideRefund(finalRefundId, "decline", "Not allowed")).status).toBe(409);
      const [acceptResponse, declineResponse] = await Promise.all([
        decideRefund(finalRefundId, "accept"),
        decideRefund(finalRefundId, "decline", "Racing decline"),
      ]);
      expect([acceptResponse.status, declineResponse.status].sort()).toEqual([200, 409]);
      const resolved = await prisma.refund.findUniqueOrThrow({ where: { id: finalRefundId } });
      expect(["completed", "declined"]).toContain(resolved.status);
      expect(resolved.openUserId).toBeNull();
      expect(
        await prisma.walletTransaction.count({
          where: {
            wallet: { userId: member.id, type: WalletType.WITHDRAW },
            referenceType: "refund",
            referenceId: finalRefundId,
          },
        }),
      ).toBe(resolved.status === "completed" ? 1 : 0);
    });

    it("blocks only available qualifying bonuses, while washed-out and cancelled awards do not block", async () => {
      const packages = await prisma.package.findMany({ orderBy: { level: "asc" } });
      const member = await createMember("Available bonus refund member");
      await prisma.user.update({ where: { id: member.id }, data: { sponsorId: member.id } });
      await fundMainWallet(
        member.id,
        packages.reduce((sum, packageItem) => sum + packageItem.pricePaise, 0),
      );
      let masteryActivation: Awaited<ReturnType<typeof activatePackage>> | undefined;
      for (let activationIndex = 0; activationIndex < packages.length; activationIndex += 1) {
        masteryActivation = await activatePackage(member.id, member.userId, randomUUID());
      }
      if (!masteryActivation) throw new Error("Mastery activation was not created");
      const masteryBonus = await prisma.ledgerEntry.findFirstOrThrow({
        where: {
          sourceOrderId: masteryActivation.orderId,
          beneficiaryId: member.id,
          type: "MASTERY",
        },
      });
      await prisma.$transaction((transaction) =>
        releasePendingBonusesForOrder(transaction, masteryActivation.orderId),
      );
      await transferWithdrawToMain(member.id, 100_000, randomUUID());
      await requestWithdrawal(member.id, 150_000, randomUUID());
      expect((await requestRefund(member.id, masteryActivation.orderId)).status).toBe(409);
      expect(
        (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: masteryBonus.id } })).status,
      ).toBe(LedgerEntryStatus.AVAILABLE);

      const starter = packages[0];
      for (const status of [LedgerEntryStatus.WASHED_OUT, LedgerEntryStatus.CANCELLED]) {
        const sponsor = await createMember(`${status} bonus sponsor`);
        await fundMainWallet(sponsor.id, starter.pricePaise);
        const sponsorActivation = await activatePackage(sponsor.id, sponsor.userId, randomUUID());
        const downline = await createMember(`${status} bonus downline`, sponsor.id);
        const payer = await createMember(`${status} bonus payer`);
        await fundMainWallet(payer.id, starter.pricePaise);
        const downlineActivation = await activatePackage(payer.id, downline.userId, randomUUID());
        const bonus = await prisma.ledgerEntry.findFirstOrThrow({
          where: {
            sourceOrderId: downlineActivation.orderId,
            beneficiaryId: sponsor.id,
            type: "STARTER",
            qualifiedByOrderId: sponsorActivation.orderId,
          },
        });
        await prisma.ledgerEntry.update({ where: { id: bonus.id }, data: { status } });
        if (status === LedgerEntryStatus.CANCELLED) {
          await prisma.job.update({
            where: { uniqueKey: `bonus:release:${bonus.id}` },
            data: { status: JobStatus.CANCELLED },
          });
        }

        const requestResponse = await requestRefund(sponsor.id, sponsorActivation.orderId);
        expect(requestResponse.status).toBe(202);
      }
    });

    it("serializes a sponsor refund request against release of its qualifying bonus", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const sponsor = await createMember("Sponsor refund release race");
      await fundMainWallet(sponsor.id, starter.pricePaise);
      const sponsorActivation = await activatePackage(sponsor.id, sponsor.userId, randomUUID());
      const downline = await createMember("Sponsor refund release downline", sponsor.id);
      const payer = await createMember("Sponsor refund release payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const downlineActivation = await activatePackage(payer.id, downline.userId, randomUUID());
      const bonus = await prisma.ledgerEntry.findFirstOrThrow({
        where: {
          sourceOrderId: downlineActivation.orderId,
          beneficiaryId: sponsor.id,
          type: "STARTER",
          qualifiedByOrderId: sponsorActivation.orderId,
        },
      });
      const releaseJob = await prisma.job.findUniqueOrThrow({
        where: { uniqueKey: `bonus:release:${bonus.id}` },
      });
      const dueAt = new Date(Date.now() + 60_000);
      await prisma.order.update({
        where: { id: downlineActivation.orderId },
        data: { refundEligibleUntil: dueAt },
      });
      await prisma.ledgerEntry.update({ where: { id: bonus.id }, data: { availableAt: dueAt } });
      await prisma.job.update({ where: { id: releaseJob.id }, data: { runAt: dueAt } });

      const [requestResponse, releaseCount] = await Promise.all([
        requestRefund(sponsor.id, sponsorActivation.orderId),
        releaseDueBonuses(dueAt, 100),
      ]);
      const finalBonus = await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } });
      if (requestResponse.status === 202) {
        expect(releaseCount).toBe(0);
        expect(finalBonus.status).toBe(LedgerEntryStatus.PENDING);
        const { refundId } = (await requestResponse.json()) as { refundId: string };
        expect((await decideRefund(refundId, "accept")).status).toBe(200);
        expect(
          (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status,
        ).toBe(LedgerEntryStatus.CANCELLED);
        expect((await prisma.job.findUniqueOrThrow({ where: { id: releaseJob.id } })).status).toBe(
          JobStatus.CANCELLED,
        );
      } else {
        expect(requestResponse.status).toBe(409);
        expect(releaseCount).toBe(1);
        expect(finalBonus.status).toBe(LedgerEntryStatus.AVAILABLE);
        expect((await prisma.job.findUniqueOrThrow({ where: { id: releaseJob.id } })).status).toBe(
          JobStatus.COMPLETED,
        );
      }
    });

    it("cancels only pending bonuses qualified by a refunded Starter activation", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const sponsor = await createMember("Refunded Starter bonus sponsor");
      await prisma.user.update({ where: { id: sponsor.id }, data: { sponsorId: sponsor.id } });
      const unrelatedSponsor = await createMember("Unrelated Starter bonus sponsor");
      await prisma.user.update({
        where: { id: unrelatedSponsor.id },
        data: { sponsorId: unrelatedSponsor.id },
      });
      await Promise.all([
        fundMainWallet(sponsor.id, starter.pricePaise),
        fundMainWallet(unrelatedSponsor.id, starter.pricePaise),
      ]);
      const sponsorStarter = await activatePackage(sponsor.id, sponsor.userId, randomUUID());
      const unrelatedSponsorStarter = await activatePackage(
        unrelatedSponsor.id,
        unrelatedSponsor.userId,
        randomUUID(),
      );

      const recipient = await createMember("Related Starter bonus recipient", sponsor.id);
      const unrelatedRecipient = await createMember(
        "Unrelated Starter bonus recipient",
        unrelatedSponsor.id,
      );
      const [payer, unrelatedPayer] = await Promise.all([
        createMember("Related Starter bonus payer"),
        createMember("Unrelated Starter bonus payer"),
      ]);
      await Promise.all([
        fundMainWallet(payer.id, starter.pricePaise),
        fundMainWallet(unrelatedPayer.id, starter.pricePaise),
      ]);
      const [recipientActivation, unrelatedActivation] = await Promise.all([
        activatePackage(payer.id, recipient.userId, randomUUID()),
        activatePackage(unrelatedPayer.id, unrelatedRecipient.userId, randomUUID()),
      ]);
      const [relatedBonus, unrelatedBonus] = await Promise.all([
        prisma.ledgerEntry.findFirstOrThrow({
          where: {
            sourceOrderId: recipientActivation.orderId,
            beneficiaryId: sponsor.id,
            type: "STARTER",
          },
        }),
        prisma.ledgerEntry.findFirstOrThrow({
          where: {
            sourceOrderId: unrelatedActivation.orderId,
            beneficiaryId: unrelatedSponsor.id,
            type: "STARTER",
          },
        }),
      ]);
      expect(relatedBonus.qualifiedByOrderId).toBe(sponsorStarter.orderId);
      expect(unrelatedBonus.qualifiedByOrderId).toBe(unrelatedSponsorStarter.orderId);
      const relatedJob = await prisma.job.findUniqueOrThrow({
        where: { uniqueKey: `bonus:release:${relatedBonus.id}` },
      });
      const unrelatedJob = await prisma.job.findUniqueOrThrow({
        where: { uniqueKey: `bonus:release:${unrelatedBonus.id}` },
      });

      const requestResponse = await requestRefund(sponsor.id, sponsorStarter.orderId);
      expect(requestResponse.status).toBe(202);
      const { refundId } = (await requestResponse.json()) as { refundId: string };
      expect((await decideRefund(refundId, "accept")).status).toBe(200);
      expect(
        (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: relatedBonus.id } })).status,
      ).toBe(LedgerEntryStatus.CANCELLED);
      expect((await prisma.job.findUniqueOrThrow({ where: { id: relatedJob.id } })).status).toBe(
        JobStatus.CANCELLED,
      );
      expect(
        (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: unrelatedBonus.id } })).status,
      ).toBe(LedgerEntryStatus.PENDING);
      expect((await prisma.job.findUniqueOrThrow({ where: { id: unrelatedJob.id } })).status).toBe(
        JobStatus.PENDING,
      );
    });

    it("cancels a concurrent sponsor award when its qualifying package refund is accepted", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const sponsor = await createMember("Concurrent bonus refund sponsor");
      await fundMainWallet(sponsor.id, starter.pricePaise);
      const sponsorActivation = await activatePackage(sponsor.id, sponsor.userId, randomUUID());
      const recipient = await createMember("Concurrent bonus refund recipient", sponsor.id);
      const payer = await createMember("Concurrent bonus refund payer");
      await fundMainWallet(payer.id, starter.pricePaise);

      const [requestResponse, recipientActivation] = await Promise.all([
        requestRefund(sponsor.id, sponsorActivation.orderId),
        activatePackage(payer.id, recipient.userId, randomUUID()),
      ]);
      expect(requestResponse.status).toBe(202);
      const { refundId } = (await requestResponse.json()) as { refundId: string };
      const bonus = await prisma.ledgerEntry.findFirstOrThrow({
        where: {
          sourceOrderId: recipientActivation.orderId,
          beneficiaryId: sponsor.id,
          type: "STARTER",
        },
      });
      expect(bonus.qualifiedByOrderId).toBe(sponsorActivation.orderId);
      expect(bonus.status).toBe(LedgerEntryStatus.PENDING);
      const releaseJob = await prisma.job.findUniqueOrThrow({
        where: { uniqueKey: `bonus:release:${bonus.id}` },
      });

      expect((await decideRefund(refundId, "accept")).status).toBe(200);
      expect((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status).toBe(
        LedgerEntryStatus.CANCELLED,
      );
      expect((await prisma.job.findUniqueOrThrow({ where: { id: releaseJob.id } })).status).toBe(
        JobStatus.CANCELLED,
      );
      expect(
        await prisma.walletTransaction.count({
          where: { referenceType: "ledger_entry", referenceId: bonus.id },
        }),
      ).toBe(0);
    });

    it("rejects requests by another member, after content access, for the root, for old packages, and for top-ups", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const recipient = await createMember("Rejected refund recipient");
      const payer = await createMember("Rejected refund payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
      expect((await requestRefund(members.otherMember.id, activation.orderId)).status).toBe(403);

      const ebookId = await createAssignedContent(ContentType.EBOOK, 1);
      expect((await requestLibraryConfirmation(recipient.id, ebookId, true)).status).toBe(200);
      expect((await requestRefund(recipient.id, activation.orderId)).status).toBe(409);

      const rootPayer = await createMember("Root package payer");
      const rootStarter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const rootOrder = await prisma.order.create({
        data: {
          userId: rootId,
          payerId: rootPayer.id,
          packageId: rootStarter.id,
          pricePaise: rootStarter.pricePaise,
          refundFeePaise: rootStarter.refundFeePaise,
          gstRate: rootStarter.gstRate,
          status: "paid",
          activatedAt: new Date(),
          refundEligibleUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      });
      expect((await requestRefund(rootId, rootOrder.id)).status).toBe(403);

      const oldPackageRecipient = await createMember("Old package refund recipient");
      const upgradePayer = await createMember("Old package refund payer");
      const intern = await prisma.package.findUniqueOrThrow({ where: { level: 2 } });
      await fundMainWallet(upgradePayer.id, starter.pricePaise + intern.pricePaise);
      const starterActivation = await activatePackage(
        upgradePayer.id,
        oldPackageRecipient.userId,
        randomUUID(),
      );
      await activatePackage(upgradePayer.id, oldPackageRecipient.userId, randomUUID());
      expect((await requestRefund(oldPackageRecipient.id, starterActivation.orderId)).status).toBe(
        409,
      );

      const topUpOwner = await createMember("Top-up refund rejection member");
      const topUp = await prisma.qrTopUp.create({
        data: {
          userId: topUpOwner.id,
          amountPaise: 100,
          utr: String(randomInt(0, 1_000_000_000_000)).padStart(12, "0"),
          screenshotKey: `${randomUUID()}.png`,
        },
      });
      expect((await requestRefund(topUpOwner.id, topUp.id)).status).toBe(404);
    });

    it("serializes concurrent duplicate requests and repeated acceptance to one credit", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const recipient = await createMember("Concurrent duplicate refund recipient");
      const payer = await createMember("Concurrent duplicate refund payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
      const key = randomUUID();
      const [first, second] = await Promise.all([
        requestRefund(recipient.id, activation.orderId, key),
        requestRefund(recipient.id, activation.orderId, key),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 202]);
      const [firstBody, secondBody] = await Promise.all([first.json(), second.json()]);
      expect(firstBody.refundId).toBe(secondBody.refundId);
      expect((await requestRefund(recipient.id, activation.orderId)).status).toBe(409);

      const firstAccept = await decideRefund(firstBody.refundId, "accept");
      expect(firstAccept.status).toBe(200);
      expect((await decideRefund(firstBody.refundId, "accept")).status).toBe(200);
      expect(
        await prisma.walletTransaction.count({
          where: {
            wallet: { userId: recipient.id, type: WalletType.WITHDRAW },
            referenceType: "refund",
            referenceId: firstBody.refundId,
            direction: WalletDirection.CREDIT,
          },
        }),
      ).toBe(1);
    });

    it("serializes a refund request against confirmed package access", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const recipient = await createMember("Refund access race recipient");
      const payer = await createMember("Refund access race payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
      const videoId = await createAssignedContent(ContentType.VIDEO, 1);
      const [requestResponse, accessResponse] = await Promise.all([
        requestRefund(recipient.id, activation.orderId),
        requestLibraryConfirmation(recipient.id, videoId, true),
      ]);
      if (requestResponse.status === 202) {
        expect([404, 409]).toContain(accessResponse.status);
        const { refundId } = (await requestResponse.json()) as { refundId: string };
        expect((await decideRefund(refundId, "accept")).status).toBe(200);
        expect(await prisma.contentAccess.count({ where: { orderId: activation.orderId } })).toBe(
          0,
        );
        expect(
          await prisma.order.findUniqueOrThrow({ where: { id: activation.orderId } }),
        ).toMatchObject({ status: "refunded", refundClosedAt: expect.any(Date) });
      } else {
        expect(requestResponse.status).toBe(409);
        expect(accessResponse.status).toBe(200);
        expect(await prisma.contentAccess.count({ where: { orderId: activation.orderId } })).toBe(
          1,
        );
        expect(
          await prisma.refund.findFirst({ where: { orderId: activation.orderId } }),
        ).toBeNull();
      }
    });

    it("serializes a member refund request against the package's 24-hour bonus release", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const sponsor = await createMember("Content bonus release sponsor");
      await fundMainWallet(sponsor.id, starter.pricePaise);
      await activatePackage(sponsor.id, sponsor.userId, randomUUID());
      const recipient = await createMember("Content bonus release recipient", sponsor.id);
      const payer = await createMember("Content bonus release payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, recipient.userId, randomUUID());
      const bonus = await prisma.ledgerEntry.findFirstOrThrow({
        where: { sourceOrderId: activation.orderId, beneficiaryId: sponsor.id, type: "STARTER" },
      });
      const releaseJob = await prisma.job.findUniqueOrThrow({
        where: { uniqueKey: `bonus:release:${bonus.id}` },
      });
      const dueAt = new Date(Date.now() + 60_000);
      await prisma.order.update({
        where: { id: activation.orderId },
        data: { refundEligibleUntil: dueAt },
      });
      await prisma.ledgerEntry.update({ where: { id: bonus.id }, data: { availableAt: dueAt } });
      await prisma.job.update({ where: { id: releaseJob.id }, data: { runAt: dueAt } });

      const [requestResponse, releaseCount] = await Promise.all([
        requestRefund(recipient.id, activation.orderId),
        releaseDueBonuses(dueAt, 100),
      ]);
      const finalBonus = await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } });
      if (requestResponse.status === 202) {
        expect(releaseCount).toBe(0);
        expect(finalBonus.status).toBe(LedgerEntryStatus.PENDING);
        const { refundId } = (await requestResponse.json()) as { refundId: string };
        expect((await decideRefund(refundId, "accept")).status).toBe(200);
        expect(
          (await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: bonus.id } })).status,
        ).toBe(LedgerEntryStatus.CANCELLED);
        expect((await prisma.job.findUniqueOrThrow({ where: { id: releaseJob.id } })).status).toBe(
          JobStatus.CANCELLED,
        );
      } else {
        expect(requestResponse.status).toBe(409);
        expect(releaseCount).toBe(1);
        expect(finalBonus.status).toBe(LedgerEntryStatus.AVAILABLE);
        expect((await prisma.job.findUniqueOrThrow({ where: { id: releaseJob.id } })).status).toBe(
          JobStatus.COMPLETED,
        );
      }
    });

    it("notifies the payer after acceptance and retries a failed notification through cron", async () => {
      const starter = await prisma.package.findUniqueOrThrow({ where: { level: 1 } });
      const member = await createMember("Notification retry member");
      const payer = await createMember("Notification retry payer");
      await fundMainWallet(payer.id, starter.pricePaise);
      const activation = await activatePackage(payer.id, member.userId, randomUUID());
      const requestResponse = await requestRefund(member.id, activation.orderId);
      expect(requestResponse.status).toBe(202);
      const { refundId } = (await requestResponse.json()) as { refundId: string };
      jest.mocked(sendEmail).mockRejectedValueOnce(new Error("test SMTP failure"));
      const acceptResponse = await decideRefund(refundId, "accept");
      expect(acceptResponse.status).toBe(200);
      expect((await acceptResponse.json()).payerNotificationStatus).toBe("failed");
      const job = await prisma.job.findUniqueOrThrow({
        where: { uniqueKey: `refund:notify-payer:${refundId}` },
      });
      expect(job.status).toBe(JobStatus.FAILED);

      expect(
        (
          await fetch(`${baseUrl}/jobs/process-refund-notifications`, {
            method: "POST",
          })
        ).status,
      ).toBe(401);
      const cronResponse = await fetch(`${baseUrl}/jobs/process-refund-notifications`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cronSecret}` },
      });
      expect(cronResponse.status).toBe(200);
      expect(await cronResponse.json()).toEqual({ sent: 1 });
      expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe(
        JobStatus.COMPLETED,
      );
    });
  });
});
