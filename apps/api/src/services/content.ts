import { randomUUID } from "node:crypto";
import { copyFile, mkdir, open, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ContentType, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";

export const MAX_EBOOK_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

export class ContentManagementError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ContentManagementError";
  }
}

export interface UploadedContentFile {
  path: string;
  originalname: string;
  mimetype: string;
  size: number;
}

export interface PrivateEbookStorage {
  store(file: UploadedContentFile): Promise<{ storageKey: string }>;
  read(storageKey: string): Promise<Buffer>;
  remove(storageKey: string): Promise<void>;
}

export interface ProtectedVideoProvider {
  upload(file: UploadedContentFile): Promise<{ assetId: string }>;
  read(assetId: string): Promise<{ bytes: Buffer; mimeType: string }>;
  remove(assetId: string): Promise<void>;
}

export interface ContentAdapters {
  ebooks: PrivateEbookStorage;
  videos: ProtectedVideoProvider;
}

const localStorageRoot = path.join(os.tmpdir(), "learn2trades-private-content");

class LocalFakeEbookStorage implements PrivateEbookStorage {
  async store(file: UploadedContentFile) {
    const storageKey = randomUUID();
    await mkdir(localStorageRoot, { recursive: true });
    await copyFile(file.path, path.join(localStorageRoot, `${storageKey}.pdf`));
    return { storageKey };
  }

  async remove(storageKey: string) {
    await rm(path.join(localStorageRoot, `${storageKey}.pdf`), { force: true });
  }

  async read(storageKey: string) {
    if (!/^[\w-]+$/.test(storageKey)) {
      throw new ContentManagementError(404, "eBook file not found");
    }
    return readFile(path.join(localStorageRoot, `${storageKey}.pdf`));
  }
}

class LocalFakeVideoProvider implements ProtectedVideoProvider {
  async upload(file: UploadedContentFile) {
    const assetId = randomUUID();
    const extension = path.extname(file.originalname).toLowerCase();
    await mkdir(localStorageRoot, { recursive: true });
    await copyFile(file.path, path.join(localStorageRoot, `${assetId}${extension}`));
    return { assetId };
  }

  async remove(assetId: string) {
    await Promise.all(
      [".mp4", ".webm"].map((extension) =>
        rm(path.join(localStorageRoot, `${assetId}${extension}`), { force: true }),
      ),
    );
  }

  async read(assetId: string) {
    if (!/^[\w-]+$/.test(assetId)) {
      throw new ContentManagementError(404, "Video file not found");
    }
    for (const [extension, mimeType] of [
      [".mp4", "video/mp4"],
      [".webm", "video/webm"],
    ]) {
      try {
        return {
          bytes: await readFile(path.join(localStorageRoot, `${assetId}${extension}`)),
          mimeType,
        };
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") {
          throw error;
        }
      }
    }
    throw new ContentManagementError(404, "Video file not found");
  }
}

let contentAdapters: ContentAdapters | undefined;

export function getContentAdapters(): ContentAdapters {
  if (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test") {
    throw new ContentManagementError(
      503,
      "Private storage and video provider integrations are not configured",
    );
  }
  contentAdapters ??= {
    ebooks: new LocalFakeEbookStorage(),
    videos: new LocalFakeVideoProvider(),
  };
  return contentAdapters;
}

export function validateUpload(
  type: ContentType,
  originalName: string,
  mimetype: string,
  size: number,
  signature: Buffer,
) {
  const extension = path.extname(originalName).toLowerCase();
  if (type === ContentType.EBOOK) {
    if (extension !== ".pdf" || mimetype !== "application/pdf") {
      throw new ContentManagementError(400, "eBooks must be uploaded as PDF files");
    }
    if (size > MAX_EBOOK_BYTES) {
      throw new ContentManagementError(413, "eBook files must be 20 MB or smaller");
    }
    if (signature.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new ContentManagementError(400, "The uploaded file is not a valid PDF");
    }
    return;
  }

  const isMp4 =
    extension === ".mp4" &&
    mimetype === "video/mp4" &&
    signature.length >= 8 &&
    signature.subarray(4, 8).toString("ascii") === "ftyp";
  const isWebm =
    extension === ".webm" &&
    mimetype === "video/webm" &&
    signature.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (!isMp4 && !isWebm) {
    throw new ContentManagementError(400, "Videos must be valid MP4 or WebM files");
  }
  if (size > MAX_VIDEO_BYTES) {
    throw new ContentManagementError(413, "Video files must be 500 MB or smaller");
  }
}

async function readSignature(filePath: string) {
  const file = await open(filePath, "r");
  try {
    const signature = Buffer.alloc(12);
    const { bytesRead } = await file.read(signature, 0, signature.length, 0);
    return signature.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function uploadContent(input: {
  type: ContentType;
  title: string;
  file: UploadedContentFile;
}) {
  const title = input.title.trim();
  if (title.length < 1 || title.length > 200) {
    throw new ContentManagementError(400, "Title must be between 1 and 200 characters");
  }
  validateUpload(
    input.type,
    input.file.originalname,
    input.file.mimetype,
    input.file.size,
    await readSignature(input.file.path),
  );

  const adapters = getContentAdapters();
  if (input.type === ContentType.EBOOK) {
    const { storageKey } = await adapters.ebooks.store(input.file);
    return persistUploadedItem(
      () =>
        prisma.contentItem.create({
          data: { type: input.type, title, storageKey },
          select: { id: true, type: true, title: true, createdAt: true },
        }),
      () => adapters.ebooks.remove(storageKey),
    );
  }
  const { assetId } = await adapters.videos.upload(input.file);
  return persistUploadedItem(
    () =>
      prisma.contentItem.create({
        data: { type: input.type, title, providerAssetId: assetId },
        select: { id: true, type: true, title: true, createdAt: true },
      }),
    () => adapters.videos.remove(assetId),
  );
}

async function persistUploadedItem<T>(create: () => Promise<T>, cleanup: () => Promise<void>) {
  try {
    return await create();
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      console.error(
        JSON.stringify({
          event: "content_upload_cleanup_failed",
          error: cleanupError instanceof Error ? cleanupError.name : "UnknownError",
        }),
      );
    }
    throw error;
  }
}

export async function listAdminContent() {
  const [packages, contentItems] = await Promise.all([
    prisma.package.findMany({
      orderBy: { level: "asc" },
      select: {
        id: true,
        level: true,
        name: true,
        packageContent: {
          orderBy: { createdAt: "asc" },
          select: {
            contentItem: { select: { id: true, type: true, title: true, createdAt: true } },
          },
        },
      },
    }),
    prisma.contentItem.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        type: true,
        title: true,
        createdAt: true,
        packageContent: { select: { package: { select: { level: true, name: true } } } },
      },
    }),
  ]);
  return {
    packages: packages.map((item) => ({
      id: item.id,
      level: item.level,
      name: item.name,
      materials: item.packageContent.map(({ contentItem }) => contentItem),
    })),
    contentItems: contentItems.map((item) => ({
      id: item.id,
      type: item.type,
      title: item.title,
      createdAt: item.createdAt,
      assignedPackage: item.packageContent[0]?.package ?? null,
    })),
  };
}

const packageEbookLimits: Record<number, number> = { 1: 3, 2: 6, 3: 3, 4: 6 };

export async function assignContentToPackage(contentItemId: string, packageLevel: number) {
  const packageId = await prisma.package.findUnique({
    where: { level: packageLevel },
    select: { id: true },
  });
  if (!packageId) {
    throw new ContentManagementError(404, "Package not found");
  }

  try {
    return await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw(
        Prisma.sql`SELECT id FROM packages WHERE id = ${packageId.id} FOR UPDATE`,
      );

      const content = await transaction.contentItem.findUnique({
        where: { id: contentItemId },
        select: { id: true, type: true },
      });
      if (!content) {
        throw new ContentManagementError(404, "Content item not found");
      }
      if (content.type === ContentType.VIDEO && packageLevel < 3) {
        throw new ContentManagementError(400, "Videos can only be assigned to Explorer or Mastery");
      }

      const existing = await transaction.packageContent.findUnique({
        where: { packageId_contentItemId: { packageId: packageId.id, contentItemId } },
        select: { contentItemId: true },
      });
      if (existing) {
        return { packageId: packageId.id, contentItemId };
      }

      if (content.type === ContentType.EBOOK) {
        const assignedEbooks = await transaction.packageContent.count({
          where: { packageId: packageId.id, contentItem: { type: ContentType.EBOOK } },
        });
        if (assignedEbooks >= packageEbookLimits[packageLevel]) {
          throw new ContentManagementError(
            409,
            "This package already has its full eBook allowance",
          );
        }
      }

      await transaction.packageContent.create({
        data: { packageId: packageId.id, contentItemId },
      });
      return { packageId: packageId.id, contentItemId };
    });
  } catch (error) {
    if (error instanceof ContentManagementError) {
      throw error;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ContentManagementError(409, "A material can only be assigned to one package");
    }
    throw error;
  }
}

export async function unassignContentFromPackage(contentItemId: string, packageLevel: number) {
  const result = await prisma.packageContent.deleteMany({
    where: { contentItemId, package: { level: packageLevel } },
  });
  if (result.count === 0) {
    throw new ContentManagementError(404, "Package assignment not found");
  }
}

export async function listMemberPackages(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { level: true },
  });
  if (!user) {
    throw new ContentManagementError(401, "Member account not found");
  }

  const packages = await prisma.package.findMany({
    orderBy: { level: "asc" },
    select: {
      level: true,
      name: true,
      pricePaise: true,
      gstRate: true,
      packageContent: {
        orderBy: { createdAt: "asc" },
        select: { contentItem: { select: { type: true, title: true } } },
      },
    },
  });
  return {
    memberLevel: user.level,
    packages: packages.map((item) => ({
      level: item.level,
      name: item.name,
      pricePaise: item.pricePaise,
      gstRate: Number(item.gstRate),
      owned: item.level <= user.level,
      canPurchase: item.level === user.level + 1,
      materials: item.packageContent.map(({ contentItem }) => ({
        type: contentItem.type,
        title: contentItem.title,
      })),
    })),
  };
}
