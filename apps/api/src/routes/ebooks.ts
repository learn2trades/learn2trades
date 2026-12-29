import { Router } from "express";
import { z } from "zod";
import { ContentType } from "@prisma/client";
import type { AuthRequest } from "../middleware/auth.js";
import { requireAuth } from "../middleware/auth.js";
import { sendApiError } from "../middleware/error.js";
import { LibraryError, readSignedLibraryContent } from "../services/library.js";

export const ebooksRouter = Router();
export const videosRouter = Router();

const signedContentParams = z.object({
  contentItemId: z.string().min(1).max(30),
});

function signedToken(request: import("express").Request, response: import("express").Response) {
  const parsed = z.string().min(1).max(4096).safeParse(request.query.token);
  if (!parsed.success) {
    sendApiError(response, 400, "A signed content link is required");
    return null;
  }
  return parsed.data;
}

function contentFileName(title: string) {
  const safeTitle = title.replace(/[^\w.-]+/g, "_").slice(0, 100) || "ebook";
  return `attachment; filename="${safeTitle}.pdf"`;
}

ebooksRouter.get("/:contentItemId", requireAuth, async (request, response, next) => {
  const authRequest = request as AuthRequest;
  if (authRequest.role !== "member" || !authRequest.userId) {
    sendApiError(response, 403, "Member access required");
    return;
  }
  try {
    const { contentItemId } = signedContentParams.parse(request.params);
    const token = signedToken(request, response);
    if (!token) return;
    const content = await readSignedLibraryContent(
      authRequest.userId,
      contentItemId,
      token,
      ContentType.EBOOK,
    );
    response
      .set("Cache-Control", "private, no-store")
      .set("Content-Type", "application/pdf")
      .set("Content-Disposition", contentFileName(content.title))
      .send(content.bytes);
  } catch (error) {
    if (error instanceof LibraryError) {
      sendApiError(response, error.status, error.message);
      return;
    }
    next(error);
  }
});

videosRouter.get("/:contentItemId", requireAuth, async (request, response, next) => {
  const authRequest = request as AuthRequest;
  if (authRequest.role !== "member" || !authRequest.userId) {
    sendApiError(response, 403, "Member access required");
    return;
  }
  try {
    const { contentItemId } = signedContentParams.parse(request.params);
    const token = signedToken(request, response);
    if (!token) return;
    const content = await readSignedLibraryContent(
      authRequest.userId,
      contentItemId,
      token,
      ContentType.VIDEO,
    );
    response
      .set("Cache-Control", "private, no-store")
      .set("Cross-Origin-Resource-Policy", "cross-origin")
      .set("Content-Type", content.mimeType ?? "application/octet-stream")
      .set("Content-Disposition", "inline")
      .send(content.bytes);
  } catch (error) {
    if (error instanceof LibraryError) {
      sendApiError(response, error.status, error.message);
      return;
    }
    next(error);
  }
});
