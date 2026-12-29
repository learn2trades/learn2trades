import { createHmac, timingSafeEqual } from "node:crypto";
import { ContentType, Prisma } from "@prisma/client";
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { prisma } from "../lib/prisma.js";
import { withTransaction } from "../lib/transaction.js";
import { getContentAdapters } from "./content.js";
import { processMatrixPlacements } from "./matrix.js";
import { releasePendingBonusesForOrder } from "./wallets.js";

const SIGNED_LINK_TTL_SECONDS = 5 * 60;
const ROOT_MEMBER_USER_ID = "LT0000001";
const refundedStatuses = ["completed", "refunded", "succeeded"];

export class LibraryError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LibraryError";
  }
}

type LinkClaims = {
  contentItemId: string;
  orderId: string | null;
  userId: string;
  expiresAt: number;
};

function isRootLibraryAccount(member: { userId: string; level: number; status: string }) {
  return member.userId === ROOT_MEMBER_USER_ID && member.level === 4 && member.status === "ACTIVE";
}

function signPayload(payload: string) {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_ACCESS_SECRET must be configured to sign content links");
  }
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function createSignedToken(claims: LinkClaims) {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${signPayload(payload)}`;
}

function readSignedToken(token: string): LinkClaims {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) {
    throw new LibraryError(403, "Invalid content link");
  }
  const expected = Buffer.from(signPayload(payload), "base64url");
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new LibraryError(403, "Invalid content link");
  }

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new LibraryError(403, "Invalid content link");
  }
  if (
    typeof claims !== "object" ||
    claims === null ||
    !("contentItemId" in claims) ||
    typeof claims.contentItemId !== "string" ||
    !("orderId" in claims) ||
    (typeof claims.orderId !== "string" && claims.orderId !== null) ||
    !("userId" in claims) ||
    typeof claims.userId !== "string" ||
    !("expiresAt" in claims) ||
    typeof claims.expiresAt !== "number" ||
    !Number.isInteger(claims.expiresAt)
  ) {
    throw new LibraryError(403, "Invalid content link");
  }
  if (claims.expiresAt <= Math.floor(Date.now() / 1000)) {
    throw new LibraryError(410, "Content link has expired");
  }
  return claims as LinkClaims;
}

function hasActiveRefundWindow(
  order: {
    packageLevel: number;
    refundEligibleUntil: Date | null;
    refundClosedAt: Date | null;
  },
  now: Date,
) {
  return (
    order.packageLevel === 1 &&
    order.refundEligibleUntil !== null &&
    order.refundEligibleUntil > now &&
    order.refundClosedAt === null
  );
}

async function findOwnedOrder(userId: string, contentItemId: string) {
  return prisma.order.findFirst({
    where: {
      userId,
      status: "paid",
      activatedAt: { not: null },
      refunds: { none: { status: { in: [...refundedStatuses, "requested"] } } },
      package: { packageContent: { some: { contentItemId } } },
      contentAccess: { some: { userId, contentItemId } },
    },
    orderBy: { activatedAt: "desc" },
    select: {
      id: true,
      contentAccess: {
        where: { userId, contentItemId },
        select: { user: { select: { userId: true } } },
        take: 1,
      },
      package: {
        select: {
          packageContent: {
            where: { contentItemId },
            select: {
              contentItem: {
                select: {
                  id: true,
                  type: true,
                  title: true,
                  storageKey: true,
                  providerAssetId: true,
                },
              },
            },
          },
        },
      },
    },
  });
}

export async function listMemberLibrary(userId: string) {
  const member = await prisma.user.findUnique({
    where: { id: userId },
    select: { userId: true, level: true, status: true },
  });
  if (!member) {
    return { materials: [] };
  }
  if (isRootLibraryAccount(member)) {
    const packages = await prisma.package.findMany({
      orderBy: { level: "asc" },
      select: {
        level: true,
        name: true,
        packageContent: {
          orderBy: { createdAt: "asc" },
          select: {
            contentItem: {
              select: { id: true, type: true, title: true },
            },
          },
        },
      },
    });
    return {
      materials: packages.flatMap((packageItem) =>
        packageItem.packageContent.map(({ contentItem }) => ({
          id: contentItem.id,
          type: contentItem.type,
          title: contentItem.title,
          packageLevel: packageItem.level,
          packageName: packageItem.name,
          activatedAt: null,
          refundWarning: false,
        })),
      ),
    };
  }

  const orders = await prisma.order.findMany({
    where: {
      userId,
      status: "paid",
      activatedAt: { not: null },
      refunds: { none: { status: { in: [...refundedStatuses, "requested"] } } },
    },
    orderBy: { activatedAt: "desc" },
    select: {
      activatedAt: true,
      refundEligibleUntil: true,
      refundClosedAt: true,
      package: {
        select: {
          level: true,
          name: true,
          packageContent: {
            orderBy: { createdAt: "asc" },
            select: {
              contentItem: {
                select: {
                  id: true,
                  type: true,
                  title: true,
                },
              },
            },
          },
        },
      },
      contentAccess: {
        where: { userId },
        select: { contentItemId: true },
      },
    },
  });
  const now = new Date();
  return {
    materials: orders.flatMap((order) => {
      const accessedIds = new Set(order.contentAccess.map((access) => access.contentItemId));
      return order.package.packageContent.map(({ contentItem }) => {
        return {
          id: contentItem.id,
          type: contentItem.type,
          title: contentItem.title,
          packageLevel: order.package.level,
          packageName: order.package.name,
          activatedAt: order.activatedAt,
          refundWarning:
            order.package.level === 1 &&
            accessedIds.size === 0 &&
            order.refundClosedAt === null &&
            order.refundEligibleUntil !== null &&
            order.refundEligibleUntil > now,
        };
      });
    }),
  };
}

export async function requestLibraryAccess(
  userId: string,
  contentItemId: string,
  confirm: boolean,
) {
  const access = await withTransaction(prisma, async (transaction) => {
    const member = await transaction.user.findUnique({
      where: { id: userId },
      select: { userId: true, level: true, status: true },
    });
    if (!member) {
      throw new LibraryError(404, "Content not found");
    }
    if (isRootLibraryAccount(member)) {
      await transaction.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`);
      const contentItem = await transaction.contentItem.findFirst({
        where: { id: contentItemId, packageContent: { some: {} } },
        select: { id: true, type: true, title: true },
      });
      if (!contentItem) {
        throw new LibraryError(404, "Content not found");
      }
      const existingAccess = await transaction.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`SELECT id FROM content_access
          WHERE user_id = ${userId} AND order_id IS NULL AND content_id = ${contentItemId}
          LIMIT 1 FOR UPDATE`,
      );
      if (existingAccess.length === 0) {
        await transaction.contentAccess.create({
          data: { userId, orderId: null, contentItemId },
        });
      }
      return {
        requiresConfirmation: false as const,
        contentItem,
        memberUserId: member.userId,
        orderId: null,
        shouldProcessMatrix: false,
      };
    }

    await transaction.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`);
    const orders = await transaction.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT o.id
        FROM orders o
        INNER JOIN package_content pc ON pc.package_id = o.package_id
        WHERE o.user_id = ${userId}
          AND pc.content_item_id = ${contentItemId}
          AND o.status = 'paid'
          AND o.activated_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM refunds r
            WHERE r.order_id = o.id
              AND r.status IN ('requested', 'completed', 'refunded', 'succeeded')
          )
        ORDER BY o.activated_at DESC
        LIMIT 1
        FOR UPDATE`,
    );
    const orderId = orders[0]?.id;
    if (!orderId) {
      throw new LibraryError(404, "Content not found");
    }

    const [order, contentItem, existingAccess, anyOrderAccess] = await Promise.all([
      transaction.order.findUnique({
        where: { id: orderId },
        select: {
          activatedAt: true,
          refundEligibleUntil: true,
          refundClosedAt: true,
          package: { select: { level: true } },
        },
      }),
      transaction.contentItem.findUnique({
        where: { id: contentItemId },
        select: { id: true, type: true, title: true },
      }),
      transaction.contentAccess.findUnique({
        where: {
          userId_orderId_contentItemId: { userId, orderId, contentItemId },
        },
        select: { id: true },
      }),
      transaction.contentAccess.findFirst({
        where: { userId, orderId },
        select: { id: true },
      }),
    ]);
    if (!order || !contentItem || !order.activatedAt) {
      throw new LibraryError(404, "Content not found");
    }
    const pendingRefund = await transaction.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT id FROM refunds
        WHERE order_id = ${orderId} AND status = 'requested'
        LIMIT 1 FOR UPDATE`,
    );
    if (pendingRefund.length > 0) {
      throw new LibraryError(409, "Package access is paused while its refund request is pending");
    }
    const now = new Date();
    const refundRightIsOpen = hasActiveRefundWindow(
      { ...order, packageLevel: order.package.level },
      now,
    );
    let shouldProcessMatrix =
      order.package.level === 1 &&
      (order.refundClosedAt !== null ||
        order.refundEligibleUntil === null ||
        order.refundEligibleUntil <= now);
    if (!anyOrderAccess && !confirm && refundRightIsOpen) {
      return { requiresConfirmation: true as const };
    }
    if (!existingAccess) {
      await transaction.contentAccess.create({
        data: { userId, orderId, contentItemId },
      });
    }
    if ((confirm || anyOrderAccess) && refundRightIsOpen) {
      const closed = await transaction.order.updateMany({
        where: {
          id: orderId,
          refundClosedAt: null,
          refundEligibleUntil: { gt: now },
        },
        data: { refundClosedAt: now },
      });
      if (closed.count === 1) {
        await releasePendingBonusesForOrder(transaction, orderId);
        shouldProcessMatrix = true;
      }
    }
    return {
      requiresConfirmation: false as const,
      contentItem,
      memberUserId: member.userId,
      orderId,
      shouldProcessMatrix,
    };
  });

  if (access.shouldProcessMatrix) await processMatrixPlacements();

  if (access.requiresConfirmation) {
    return {
      requiresConfirmation: true,
      warning: "Accessing this Starter package ends its refund right.",
    };
  }

  const expiresAt = Math.floor(Date.now() / 1000) + SIGNED_LINK_TTL_SECONDS;
  const token = createSignedToken({ contentItemId, orderId: access.orderId, userId, expiresAt });
  const route = access.contentItem.type === ContentType.EBOOK ? "ebooks" : "videos";
  return {
    requiresConfirmation: false,
    link: `/${route}/${encodeURIComponent(contentItemId)}?token=${encodeURIComponent(token)}`,
    expiresAt: new Date(expiresAt * 1000).toISOString(),
  };
}

export async function readSignedLibraryContent(
  userId: string,
  contentItemId: string,
  token: string,
  expectedType: ContentType,
) {
  const claims = readSignedToken(token);
  if (claims.userId !== userId || claims.contentItemId !== contentItemId) {
    throw new LibraryError(404, "Content not found");
  }
  let contentItem:
    | {
        id: string;
        type: ContentType;
        title: string;
        storageKey: string | null;
        providerAssetId: string | null;
      }
    | undefined;
  let memberUserId: string | undefined;
  if (claims.orderId === null) {
    const member = await prisma.user.findUnique({
      where: { id: userId },
      select: { userId: true, level: true, status: true },
    });
    if (!member || !isRootLibraryAccount(member)) {
      throw new LibraryError(404, "Content not found");
    }
    const rootContent = await prisma.contentItem.findFirst({
      where: {
        id: contentItemId,
        packageContent: { some: {} },
        contentAccess: { some: { userId, orderId: null } },
      },
      select: { id: true, type: true, title: true, storageKey: true, providerAssetId: true },
    });
    contentItem = rootContent ?? undefined;
    memberUserId = member.userId;
  } else {
    const order = await findOwnedOrder(userId, contentItemId);
    if (!order || order.id !== claims.orderId) {
      throw new LibraryError(404, "Content not found");
    }
    contentItem = order.package.packageContent[0]?.contentItem;
    memberUserId = order.contentAccess[0]?.user.userId;
  }
  if (!contentItem || !memberUserId || contentItem.type !== expectedType) {
    throw new LibraryError(404, "Content not found");
  }

  const adapters = getContentAdapters();
  if (expectedType === ContentType.EBOOK) {
    if (!contentItem.storageKey) {
      throw new LibraryError(404, "eBook file not found");
    }
    return {
      type: contentItem.type,
      title: contentItem.title,
      bytes: await watermarkEbook(await adapters.ebooks.read(contentItem.storageKey), memberUserId),
    };
  }
  if (!contentItem.providerAssetId) {
    throw new LibraryError(404, "Video file not found");
  }
  const video = await adapters.videos.read(contentItem.providerAssetId);
  return {
    type: contentItem.type,
    title: contentItem.title,
    bytes: video.bytes,
    mimeType: video.mimeType,
  };
}

async function watermarkEbook(bytes: Buffer, memberUserId: string) {
  const document = await PDFDocument.load(bytes);
  const font = await document.embedFont(StandardFonts.Helvetica);
  document.setSubject(`Watermarked for User ID ${memberUserId}`);
  for (const page of document.getPages()) {
    const { width, height } = page.getSize();
    page.drawText(`User ID: ${memberUserId}`, {
      x: width * 0.1,
      y: height * 0.5,
      size: Math.min(28, width / 18),
      font,
      color: rgb(0.45, 0.45, 0.45),
      opacity: 0.45,
      rotate: degrees(-30),
    });
  }
  return Buffer.from(await document.save());
}
