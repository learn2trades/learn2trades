import { createHmac, randomBytes, randomInt } from "node:crypto";
import { createServer, type Server } from "node:http";
import { writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import argon2 from "argon2";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import { ContentType, UserStatus } from "@prisma/client";
import { PDFDocument } from "pdf-lib";
import { prisma } from "../lib/prisma.js";
import { errorHandler } from "../middleware/error.js";
import { getContentAdapters } from "../services/content.js";
import { ebooksRouter, videosRouter } from "./ebooks.js";
import { memberLibraryRouter } from "./library.js";

const runIntegration = process.env.RUN_MARIADB_LIBRARY === "1";
const integrationSuite = runIntegration ? describe : describe.skip;

integrationSuite("Part 7 member library on MariaDB 12.3", () => {
  let server: Server;
  let baseUrl: string;
  let recipientToken = "";
  let payerToken = "";
  let strangerToken = "";
  let rootToken = "";
  let recipientId = "";
  let payerId = "";
  let strangerId = "";
  let rootId = "";
  let ebookId = "";
  let videoId = "";
  let strangerContentId = "";
  let ebookStorageKey = "";
  let videoAssetId = "";
  let strangerStorageKey = "";
  let ebookOrderId = "";
  let videoOrderId = "";
  let strangerOrderId = "";
  let refundedOrderId = "";
  let rootMasteryContentId = "";
  let rootInternStorageKey = "";
  let rootMasteryStorageKey = "";
  const createdContentIds: string[] = [];
  const temporaryFiles: string[] = [];
  const originalNodeEnv = process.env.NODE_ENV;

  function memberHeaders(token: string, csrf = false) {
    return {
      Cookie: `access_token=${token}; csrf_token=library-test-csrf`,
      ...(csrf
        ? {
            "Content-Type": "application/json",
            "X-CSRF-Token": "library-test-csrf",
          }
        : {}),
    };
  }

  async function createMember(suffix: number) {
    const passwordHash = await argon2.hash("library-test-passphrase", {
      type: argon2.argon2id,
    });
    const member = await prisma.user.create({
      data: {
        userId: `LT${String(2_000_000 + suffix).padStart(7, "0")}`,
        fullName: "Library test member",
        email: `library-${suffix}@gmail.com`,
        passwordHash,
        referralCode: `${randomBytes(3).toString("hex")}9`.slice(0, 7),
        level: 3,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    return member.id;
  }

  async function createPaidOrder(userId: string, payerId: string, packageLevel: number) {
    const packageItem = await prisma.package.findUniqueOrThrow({
      where: { level: packageLevel },
      select: { id: true, pricePaise: true, gstRate: true },
    });
    const order = await prisma.order.create({
      data: {
        userId,
        payerId,
        packageId: packageItem.id,
        pricePaise: packageItem.pricePaise,
        gstRate: packageItem.gstRate,
        status: "paid",
        activatedAt: new Date(),
        refundEligibleUntil: packageLevel === 1 ? new Date(Date.now() + 24 * 60 * 60 * 1000) : null,
        refundClosedAt: packageLevel === 1 ? null : new Date(),
      },
      select: { id: true },
    });
    return order.id;
  }

  async function createEbook(title: string, packageLevel: number) {
    const document = await PDFDocument.create();
    document.addPage([612, 792]);
    const bytes = Buffer.from(await document.save());
    const temporaryFile = path.join(os.tmpdir(), `library-${randomBytes(8).toString("hex")}.pdf`);
    temporaryFiles.push(temporaryFile);
    await writeFile(temporaryFile, bytes);
    const stored = await getContentAdapters().ebooks.store({
      path: temporaryFile,
      originalname: "library.pdf",
      mimetype: "application/pdf",
      size: bytes.length,
    });
    const content = await prisma.contentItem.create({
      data: { type: ContentType.EBOOK, title, storageKey: stored.storageKey },
      select: { id: true },
    });
    const packageItem = await prisma.package.findUniqueOrThrow({
      where: { level: packageLevel },
      select: { id: true },
    });
    await prisma.packageContent.create({
      data: { packageId: packageItem.id, contentItemId: content.id },
    });
    return { id: content.id, storageKey: stored.storageKey };
  }

  async function createVideo(title: string, packageLevel: number) {
    const bytes = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const temporaryFile = path.join(os.tmpdir(), `library-${randomBytes(8).toString("hex")}.mp4`);
    temporaryFiles.push(temporaryFile);
    await writeFile(temporaryFile, bytes);
    const stored = await getContentAdapters().videos.upload({
      path: temporaryFile,
      originalname: "library.mp4",
      mimetype: "video/mp4",
      size: bytes.length,
    });
    const content = await prisma.contentItem.create({
      data: { type: ContentType.VIDEO, title, providerAssetId: stored.assetId },
      select: { id: true },
    });
    const packageItem = await prisma.package.findUniqueOrThrow({
      where: { level: packageLevel },
      select: { id: true },
    });
    await prisma.packageContent.create({
      data: { packageId: packageItem.id, contentItemId: content.id },
    });
    return { id: content.id, assetId: stored.assetId };
  }

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
    expect(["127.0.0.1", "localhost", "::1"]).toContain(databaseUrl.hostname);
    expect(databaseUrl.port).toBe("3307");
    expect(databaseUrl.pathname.slice(1)).toBe("learn2trades_test");
    const target = await prisma.$queryRaw<
      Array<{ databaseName: string; serverVersion: string; serverPort: number }>
    >`SELECT DATABASE() AS databaseName, VERSION() AS serverVersion, @@port AS serverPort`;
    expect(target[0]?.databaseName).toBe("learn2trades_test");
    expect(target[0]?.serverVersion).toContain("12.3");
    expect(Number(target[0]?.serverPort)).toBe(3307);
    expect(await prisma.package.count()).toBe(4);

    const suffix = randomInt(1_000_000);
    [recipientId, payerId, strangerId] = await Promise.all([
      createMember(suffix),
      createMember((suffix + 1) % 1_000_000),
      createMember((suffix + 2) % 1_000_000),
    ]);
    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret || secret.length < 32) {
      throw new Error("JWT_ACCESS_SECRET must be set for library integration tests");
    }
    recipientToken = jwt.sign({ sub: recipientId, role: "member" }, secret);
    payerToken = jwt.sign({ sub: payerId, role: "member" }, secret);
    strangerToken = jwt.sign({ sub: strangerId, role: "member" }, secret);

    ebookOrderId = await createPaidOrder(recipientId, payerId, 1);
    videoOrderId = await createPaidOrder(recipientId, payerId, 3);
    strangerOrderId = await createPaidOrder(strangerId, payerId, 2);
    refundedOrderId = await createPaidOrder(recipientId, payerId, 2);
    await prisma.order.update({
      where: { id: refundedOrderId },
      data: { status: "refunded" },
    });
    const ebook = await createEbook("Recipient eBook", 1);
    ebookId = ebook.id;
    ebookStorageKey = ebook.storageKey;
    createdContentIds.push(ebook.id);
    const video = await createVideo("Recipient video", 3);
    videoId = video.id;
    videoAssetId = video.assetId;
    createdContentIds.push(video.id);
    const strangerContent = await createEbook("Stranger eBook", 2);
    strangerContentId = strangerContent.id;
    strangerStorageKey = strangerContent.storageKey;
    createdContentIds.push(strangerContent.id);
    const root = await prisma.user.findUniqueOrThrow({
      where: { userId: "LT0000001" },
      select: { id: true, userId: true, level: true, status: true },
    });
    expect(root.level).toBe(4);
    expect(root.status).toBe(UserStatus.ACTIVE);
    rootId = root.id;
    expect(await prisma.order.count({ where: { userId: rootId } })).toBe(0);
    rootToken = jwt.sign({ sub: rootId, role: "member" }, secret);
    const rootInternContent = await createEbook("Root Intern library fixture", 2);
    const rootMasteryContent = await createEbook("Root Mastery library fixture", 4);
    createdContentIds.push(rootInternContent.id, rootMasteryContent.id);
    rootMasteryContentId = rootMasteryContent.id;
    rootInternStorageKey = rootInternContent.storageKey;
    rootMasteryStorageKey = rootMasteryContent.storageKey;

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/library", memberLibraryRouter);
    app.use("/ebooks", ebooksRouter);
    app.use("/videos", videosRouter);
    app.use(errorHandler);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Could not start the library integration test server");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await prisma.contentAccess.deleteMany({
      where: { contentItemId: { in: createdContentIds } },
    });
    await prisma.packageContent.deleteMany({
      where: { contentItemId: { in: createdContentIds } },
    });
    await prisma.contentItem.deleteMany({
      where: { id: { in: createdContentIds } },
    });
    await prisma.order.deleteMany({
      where: { id: { in: [ebookOrderId, videoOrderId, strangerOrderId, refundedOrderId] } },
    });
    await prisma.matrixNode.deleteMany({
      where: { userId: { in: [recipientId, payerId, strangerId] } },
    });
    for (const [key, assetId] of [
      [ebookStorageKey, null],
      [strangerStorageKey, null],
      [null, videoAssetId],
      [rootInternStorageKey, null],
      [rootMasteryStorageKey, null],
    ]) {
      if (key) await getContentAdapters().ebooks.remove(key);
      if (assetId) await getContentAdapters().videos.remove(assetId);
    }
    for (const temporaryFile of temporaryFiles) {
      await rm(temporaryFile, { force: true });
    }
    await prisma.user.deleteMany({ where: { id: { in: [recipientId, payerId, strangerId] } } });
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    await prisma.$disconnect();
  });

  it("grants the seeded root cross-package access without a refund right or activation order", async () => {
    const [orderCountBefore, bonusCountBefore, walletEntryCountBefore] = await Promise.all([
      prisma.order.count({ where: { userId: rootId } }),
      prisma.ledgerEntry.count({ where: { beneficiaryId: rootId } }),
      prisma.walletTransaction.count({ where: { wallet: { userId: rootId } } }),
    ]);
    expect(orderCountBefore).toBe(0);
    const response = await fetch(`${baseUrl}/api/library`, {
      headers: memberHeaders(rootToken),
    });
    expect(response.status).toBe(200);
    const library = (await response.json()) as {
      materials: Array<{
        id: string;
        packageLevel: number;
        refundWarning: boolean;
        activatedAt: string | null;
      }>;
    };
    expect(library.materials.map(({ packageLevel }) => packageLevel)).toEqual(
      expect.arrayContaining([1, 2, 3, 4]),
    );
    expect(library.materials.map(({ id }) => id)).toContain(rootMasteryContentId);
    expect(
      library.materials.every(({ refundWarning, activatedAt }) => !refundWarning && !activatedAt),
    ).toBe(true);

    const accessResponse = await fetch(`${baseUrl}/api/library/${rootMasteryContentId}/access`, {
      method: "POST",
      headers: memberHeaders(rootToken, true),
      body: JSON.stringify({ confirm: false }),
    });
    expect(accessResponse.status).toBe(200);
    const accessResult = (await accessResponse.json()) as {
      requiresConfirmation: boolean;
      link: string;
    };
    expect(accessResult.requiresConfirmation).toBe(false);
    const accessRecord = await prisma.contentAccess.findFirstOrThrow({
      where: { userId: rootId, contentItemId: rootMasteryContentId, orderId: null },
    });
    expect(accessRecord.orderId).toBeNull();
    expect(await prisma.order.count({ where: { userId: rootId } })).toBe(orderCountBefore);
    expect(await prisma.ledgerEntry.count({ where: { beneficiaryId: rootId } })).toBe(
      bonusCountBefore,
    );
    expect(await prisma.walletTransaction.count({ where: { wallet: { userId: rootId } } })).toBe(
      walletEntryCountBefore,
    );

    const download = await fetch(new URL(accessResult.link, baseUrl), {
      headers: memberHeaders(rootToken),
    });
    expect(download.status).toBe(200);
    const pdf = await PDFDocument.load(Buffer.from(await download.arrayBuffer()));
    const rootMember = await prisma.user.findUniqueOrThrow({
      where: { id: rootId },
      select: { userId: true },
    });
    expect(pdf.getSubject()).toContain(`Watermarked for User ID ${rootMember.userId}`);
  });

  it("lists only the activated recipient's package materials", async () => {
    const response = await fetch(`${baseUrl}/api/library`, {
      headers: memberHeaders(recipientToken),
    });
    expect(response.status).toBe(200);
    const library = (await response.json()) as {
      materials: Array<{
        id: string;
        packageName: string;
        packageLevel: number;
        refundWarning: boolean;
      }>;
    };
    expect(library.materials.map(({ id }) => id)).toEqual(
      expect.arrayContaining([ebookId, videoId]),
    );
    expect(library.materials.map(({ id }) => id)).not.toContain(rootMasteryContentId);
    expect(library.materials.every(({ packageName }) => packageName.length > 0)).toBe(true);
    expect(
      library.materials
        .filter(({ packageLevel }) => packageLevel === 1)
        .every(({ refundWarning }) => refundWarning),
    ).toBe(true);
    expect(
      library.materials
        .filter(({ packageLevel }) => packageLevel !== 1)
        .every(({ refundWarning }) => !refundWarning),
    ).toBe(true);
    expect(library.materials.map(({ id }) => id)).not.toContain(strangerContentId);

    const payerLibrary = await fetch(`${baseUrl}/api/library`, {
      headers: memberHeaders(payerToken),
    });
    expect((await payerLibrary.json()).materials).toEqual([]);
    const strangerLibrary = await fetch(`${baseUrl}/api/library`, {
      headers: memberHeaders(strangerToken),
    });
    expect(
      ((await strangerLibrary.json()) as { materials: Array<{ id: string }> }).materials.map(
        ({ id }) => id,
      ),
    ).toContain(strangerContentId);
  });

  it("warns without recording access, rejects non-owners, and records before returning the link", async () => {
    const warn = await fetch(`${baseUrl}/api/library/${ebookId}/access`, {
      method: "POST",
      headers: memberHeaders(recipientToken, true),
      body: JSON.stringify({ confirm: false }),
    });
    expect(warn.status).toBe(200);
    expect(await warn.json()).toMatchObject({ requiresConfirmation: true });
    expect(
      await prisma.contentAccess.count({ where: { userId: recipientId, contentItemId: ebookId } }),
    ).toBe(0);

    const payerAttempt = await fetch(`${baseUrl}/api/library/${ebookId}/access`, {
      method: "POST",
      headers: memberHeaders(payerToken, true),
      body: JSON.stringify({ confirm: true }),
    });
    expect(payerAttempt.status).toBe(404);
    const otherMemberContent = await fetch(`${baseUrl}/api/library/${strangerContentId}/access`, {
      method: "POST",
      headers: memberHeaders(recipientToken, true),
      body: JSON.stringify({ confirm: true }),
    });
    expect(otherMemberContent.status).toBe(404);
    expect(
      await prisma.contentAccess.count({
        where: { contentItemId: { in: [ebookId, videoId, strangerContentId] } },
      }),
    ).toBe(0);

    const confirm = await fetch(`${baseUrl}/api/library/${ebookId}/access`, {
      method: "POST",
      headers: memberHeaders(recipientToken, true),
      body: JSON.stringify({ confirm: true }),
    });
    expect(confirm.status).toBe(200);
    const result = (await confirm.json()) as {
      requiresConfirmation: boolean;
      link: string;
      expiresAt: string;
    };
    expect(result.requiresConfirmation).toBe(false);
    expect(result.link).toContain(`/ebooks/${ebookId}?token=`);
    expect(new Date(result.expiresAt).getTime()).toBeGreaterThan(Date.now());
    const access = await prisma.contentAccess.findUniqueOrThrow({
      where: {
        userId_orderId_contentItemId: {
          userId: recipientId,
          orderId: ebookOrderId,
          contentItemId: ebookId,
        },
      },
    });
    expect(access.firstAccessedAt).toBeInstanceOf(Date);
    const packageOne = await prisma.package.findUniqueOrThrow({
      where: { level: 1 },
      select: { name: true },
    });
    const afterFirstAccess = await fetch(`${baseUrl}/api/library`, {
      headers: memberHeaders(recipientToken),
    });
    const afterAccessLibrary = (await afterFirstAccess.json()) as {
      materials: Array<{ packageName: string; refundWarning: boolean }>;
    };
    expect(
      afterAccessLibrary.materials
        .filter(({ packageName }) => packageName === packageOne.name)
        .every(({ refundWarning }) => !refundWarning),
    ).toBe(true);
  });

  it("serves a watermarked eBook and denies expired signed links", async () => {
    const response = await fetch(`${baseUrl}/api/library/${ebookId}/access`, {
      method: "POST",
      headers: memberHeaders(recipientToken, true),
      body: JSON.stringify({ confirm: true }),
    });
    const { link } = (await response.json()) as { link: string };
    const fileResponse = await fetch(new URL(link, baseUrl), {
      headers: memberHeaders(recipientToken),
    });
    expect(fileResponse.status).toBe(200);
    expect(fileResponse.headers.get("content-type")).toContain("application/pdf");
    const watermarked = await PDFDocument.load(Buffer.from(await fileResponse.arrayBuffer()));
    const recipient = await prisma.user.findUniqueOrThrow({
      where: { id: recipientId },
      select: { userId: true },
    });
    expect(watermarked.getSubject()).toContain(`Watermarked for User ID ${recipient.userId}`);
    expect(watermarked.getPageCount()).toBe(1);

    const secret = process.env.JWT_ACCESS_SECRET!;
    const payload = Buffer.from(
      JSON.stringify({
        contentItemId: ebookId,
        orderId: ebookOrderId,
        userId: recipientId,
        expiresAt: Math.floor(Date.now() / 1000) - 1,
      }),
    ).toString("base64url");
    const signature = createHmac("sha256", secret).update(payload).digest("base64url");
    const expiredLink = `/ebooks/${ebookId}?token=${payload}.${signature}`;
    const expiredResponse = await fetch(new URL(expiredLink, baseUrl), {
      headers: memberHeaders(recipientToken),
    });
    expect(expiredResponse.status).toBe(410);
  });

  it("allows non-Starter video playback without a refund warning", async () => {
    const warn = await fetch(`${baseUrl}/api/library/${videoId}/access`, {
      method: "POST",
      headers: memberHeaders(recipientToken, true),
      body: JSON.stringify({ confirm: false }),
    });
    expect(await warn.json()).toMatchObject({ requiresConfirmation: false });
    expect(
      await prisma.contentAccess.count({ where: { userId: recipientId, contentItemId: videoId } }),
    ).toBe(1);

    const confirm = await fetch(`${baseUrl}/api/library/${videoId}/access`, {
      method: "POST",
      headers: memberHeaders(recipientToken, true),
      body: JSON.stringify({ confirm: true }),
    });
    const result = (await confirm.json()) as { link: string; expiresAt: string };
    const playback = await fetch(new URL(result.link, baseUrl), {
      headers: memberHeaders(recipientToken),
    });
    expect(playback.status).toBe(200);
    expect(playback.headers.get("content-type")).toBe("video/mp4");
    expect(playback.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(Buffer.from(await playback.arrayBuffer())).toEqual(
      Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
    );
    expect(new Date(result.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(5 * 60 * 1000);
    const payerPlayback = await fetch(new URL(result.link, baseUrl), {
      headers: memberHeaders(payerToken),
    });
    expect(payerPlayback.status).toBe(404);
    expect(videoOrderId).not.toBe(ebookOrderId);
    expect(strangerOrderId).not.toBe(ebookOrderId);
  });
});
