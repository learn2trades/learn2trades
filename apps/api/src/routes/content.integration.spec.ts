import { createServer, type Server } from "node:http";
import { randomBytes, randomInt } from "node:crypto";
import argon2 from "argon2";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import { ContentType, UserStatus } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { adminContentRouter, memberPackagesRouter } from "./content.js";
import { getContentAdapters } from "../services/content.js";

const runIntegration = process.env.RUN_MARIADB_CONTENT === "1";
const integrationSuite = runIntegration ? describe : describe.skip;

integrationSuite("Part 5 package content on MariaDB 12.3", () => {
  let server: Server;
  let baseUrl: string;
  let adminToken = "";
  let memberToken = "";
  let createdAdminId = "";
  let createdMemberId = "";
  const createdContentIds: string[] = [];
  const originalNodeEnv = process.env.NODE_ENV;

  async function upload(
    token: string,
    type: "EBOOK" | "VIDEO",
    title: string,
    name: string,
    mimeType: string,
    bytes: Buffer,
  ) {
    const body = new FormData();
    body.set("type", type);
    body.set("title", title);
    body.set("file", new Blob([Uint8Array.from(bytes)], { type: mimeType }), name);
    return fetch(`${baseUrl}/api/admin/content/upload`, {
      method: "POST",
      headers: {
        Cookie: `access_token=${token}; csrf_token=content-test-csrf`,
        "X-CSRF-Token": "content-test-csrf",
      },
      body,
    });
  }

  async function assign(token: string, contentItemId: string, level: number) {
    return fetch(`${baseUrl}/api/admin/content/${contentItemId}/packages/${level}`, {
      method: "POST",
      headers: {
        Cookie: `access_token=${token}; csrf_token=content-test-csrf`,
        "X-CSRF-Token": "content-test-csrf",
      },
    });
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
    const passwordHash = await argon2.hash("content-test-passphrase", {
      type: argon2.argon2id,
    });
    const admin = await prisma.admin.create({
      data: {
        name: "Content test admin",
        loginId: `contentadmin${suffix}`,
        passwordHash,
      },
      select: { id: true },
    });
    createdAdminId = admin.id;
    const member = await prisma.user.create({
      data: {
        userId: `LT${String(2_000_000 + suffix).padStart(7, "0")}`,
        fullName: "Content test member",
        email: `content-member-${suffix}@gmail.com`,
        passwordHash,
        referralCode: `${randomBytes(3).toString("hex")}9`.slice(0, 7),
        level: 1,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    createdMemberId = member.id;
    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret || secret.length < 32) {
      throw new Error("JWT_ACCESS_SECRET must be set for content integration tests");
    }
    adminToken = jwt.sign({ sub: admin.id, role: "admin" }, secret);
    memberToken = jwt.sign({ sub: member.id, role: "member" }, secret);

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/admin/content", adminContentRouter);
    app.use("/api/packages", memberPackagesRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Could not start the content integration test server");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    const adapters = getContentAdapters();
    const items = await prisma.contentItem.findMany({
      where: { id: { in: createdContentIds } },
      select: { type: true, storageKey: true, providerAssetId: true },
    });
    for (const item of items) {
      if (item.storageKey) await adapters.ebooks.remove(item.storageKey);
      if (item.providerAssetId) await adapters.videos.remove(item.providerAssetId);
    }
    await prisma.packageContent.deleteMany({ where: { contentItemId: { in: createdContentIds } } });
    await prisma.contentItem.deleteMany({ where: { id: { in: createdContentIds } } });
    if (createdAdminId) await prisma.admin.delete({ where: { id: createdAdminId } });
    if (createdMemberId) await prisma.user.delete({ where: { id: createdMemberId } });
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    await prisma.$disconnect();
  });

  it("rejects invalid, oversized, and non-admin uploads", async () => {
    const validPdf = Buffer.from("%PDF-1.7\nvalid test content");
    const invalid = await upload(
      adminToken,
      "EBOOK",
      "Wrong type",
      "wrong.txt",
      "text/plain",
      Buffer.from("not a PDF"),
    );
    expect(invalid.status).toBe(400);

    const oversizedBytes = Buffer.alloc(20 * 1024 * 1024 + 1);
    Buffer.from("%PDF-1.7").copy(oversizedBytes);
    const oversized = await upload(
      adminToken,
      "EBOOK",
      "Oversized",
      "large.pdf",
      "application/pdf",
      oversizedBytes,
    );
    expect(oversized.status).toBe(413);

    const forbidden = await upload(
      memberToken,
      "EBOOK",
      "Forbidden",
      "valid.pdf",
      "application/pdf",
      validPdf,
    );
    expect(forbidden.status).toBe(403);
    const forbiddenList = await fetch(`${baseUrl}/api/admin/content`, {
      headers: { Cookie: `access_token=${memberToken}` },
    });
    expect(forbiddenList.status).toBe(403);
  });

  it("assigns separate materials to all packages and exposes only purchase eligibility", async () => {
    const ebookCounts = [3, 6, 3, 6];
    const createdByLevel = new Map<number, string[]>();
    const existingByLevel = new Map<number, Array<{ id: string; type: ContentType }>>();
    const createdTitles: string[] = [];
    let explorerVideoId = "";
    const initialPackages = await prisma.package.findMany({
      orderBy: { level: "asc" },
      select: {
        level: true,
        packageContent: {
          select: { contentItem: { select: { id: true, type: true } } },
        },
      },
    });
    for (const item of initialPackages) {
      existingByLevel.set(
        item.level,
        item.packageContent.map(({ contentItem }) => ({
          id: contentItem.id,
          type: contentItem.type,
        })),
      );
    }

    for (const level of [1, 2, 3, 4]) {
      const existing = existingByLevel.get(level) ?? [];
      const ids = existing.map(({ id }) => id);
      const existingEbookCount = existing.filter(({ type }) => type === ContentType.EBOOK).length;
      if (existingEbookCount > (ebookCounts[level - 1] ?? 0)) {
        throw new Error(`Package ${level} already exceeds its eBook allowance`);
      }
      for (let index = existingEbookCount; index < (ebookCounts[level - 1] ?? 0); index += 1) {
        const title = `Package ${level} eBook ${index + 1}`;
        const response = await upload(
          adminToken,
          "EBOOK",
          title,
          `package-${level}-${index + 1}.pdf`,
          "application/pdf",
          Buffer.from("%PDF-1.7\ncontent"),
        );
        expect(response.status).toBe(201);
        const item = (await response.json()) as { id: string };
        createdContentIds.push(item.id);
        createdTitles.push(title);
        ids.push(item.id);
        const assigned = await assign(adminToken, item.id, level);
        expect(assigned.status).toBe(201);
      }
      if (level >= 3) {
        const title = `Package ${level} sample video`;
        const video = await upload(
          adminToken,
          "VIDEO",
          title,
          `package-${level}.mp4`,
          "video/mp4",
          Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
        );
        expect(video.status).toBe(201);
        const item = (await video.json()) as { id: string };
        createdContentIds.push(item.id);
        createdTitles.push(title);
        ids.push(item.id);
        if (level === 3) explorerVideoId = item.id;
        const assigned = await assign(adminToken, item.id, level);
        expect(assigned.status).toBe(201);
      }
      createdByLevel.set(level, ids);
    }

    const assignedElsewhere = await assign(adminToken, createdByLevel.get(1)![0]!, 2);
    expect(assignedElsewhere.status).toBe(409);
    const videoAssignedToBasicPackage = await assign(adminToken, explorerVideoId, 2);
    expect(videoAssignedToBasicPackage.status).toBe(400);
    const extraEbook = await upload(
      adminToken,
      "EBOOK",
      "Extra Starter eBook",
      "extra-starter.pdf",
      "application/pdf",
      Buffer.from("%PDF-1.7\ncontent"),
    );
    expect(extraEbook.status).toBe(201);
    const extraEbookId = ((await extraEbook.json()) as { id: string }).id;
    createdContentIds.push(extraEbookId);
    expect((await assign(adminToken, extraEbookId, 1)).status).toBe(409);

    const packageDataResponse = await fetch(`${baseUrl}/api/packages`, {
      headers: { Cookie: `access_token=${memberToken}` },
    });
    expect(packageDataResponse.status).toBe(200);
    const packageData = (await packageDataResponse.json()) as {
      packages: Array<{
        level: number;
        pricePaise: number;
        canPurchase: boolean;
        materials: Array<{ type: ContentType; title: string }>;
      }>;
    };
    expect(packageData.packages.map((item) => item.canPurchase)).toEqual([
      false,
      true,
      false,
      false,
    ]);
    for (const [index, item] of packageData.packages.entries()) {
      const level = index + 1;
      expect(item.materials.filter((material) => material.type === ContentType.EBOOK)).toHaveLength(
        ebookCounts[index] ?? 0,
      );
      if (level >= 3) {
        expect(item.materials.some((material) => material.type === ContentType.VIDEO)).toBe(true);
      }
    }
    expect(packageData.packages.map((item) => item.pricePaise)).toEqual([
      59_900, 119_900, 249_900, 599_900,
    ]);
    expect(JSON.stringify(packageData)).not.toMatch(/https?:\/\/|storageKey|providerAssetId/);
    for (const level of [0, 1, 2, 3, 4]) {
      await prisma.user.update({ where: { id: createdMemberId }, data: { level } });
      const response = await fetch(`${baseUrl}/api/packages`, {
        headers: { Cookie: `access_token=${memberToken}` },
      });
      const result = (await response.json()) as {
        packages: Array<{ level: number; canPurchase: boolean }>;
      };
      expect(result.packages.filter((item) => item.canPurchase).map((item) => item.level)).toEqual(
        level < 4 ? [level + 1] : [],
      );
    }

    const adminListResponse = await fetch(`${baseUrl}/api/admin/content`, {
      headers: { Cookie: `access_token=${adminToken}` },
    });
    expect(adminListResponse.status).toBe(200);
    const adminList = await adminListResponse.text();
    expect(adminList).not.toMatch(/https?:\/\/|storageKey|providerAssetId/);
    expect(adminList).toContain(createdTitles[0]);
    expect(adminList).toContain("Package 4 sample video");
  });
});
