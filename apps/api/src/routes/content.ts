import { ContentType } from "@prisma/client";
import { Router } from "express";
import multer from "multer";
import { rm } from "node:fs/promises";
import os from "node:os";
import { z } from "zod";
import { requireAuth, requireAdmin, type AuthRequest } from "../middleware/auth.js";
import { requireCsrf } from "../middleware/csrf.js";
import { sendApiError } from "../middleware/error.js";
import {
  assignContentToPackage,
  ContentManagementError,
  listAdminContent,
  listMemberPackages,
  MAX_VIDEO_BYTES,
  unassignContentFromPackage,
  uploadContent,
} from "../services/content.js";

export const adminContentRouter = Router();
export const memberPackagesRouter = Router();

const receiveContentFile = multer({
  dest: os.tmpdir(),
  limits: { fileSize: MAX_VIDEO_BYTES, files: 1, fields: 2, fieldSize: 2048 },
}).single("file");

function receiveUpload(
  request: import("express").Request,
  response: import("express").Response,
  next: import("express").NextFunction,
) {
  receiveContentFile(request, response, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      sendApiError(
        response,
        status,
        error.code === "LIMIT_FILE_SIZE" ? "File exceeds 500 MB" : error.message,
      );
      return;
    }
    next(error);
  });
}

const uploadFieldsSchema = z.object({
  type: z.enum(["EBOOK", "VIDEO"]),
  title: z.string().trim().min(1).max(200),
});

const packageParamsSchema = z.object({
  contentItemId: z.string().min(1).max(30),
  packageLevel: z.coerce.number().int().min(1).max(4),
});

adminContentRouter.get("/", requireAuth, requireAdmin, async (_request, response, next) => {
  try {
    response.json(await listAdminContent());
  } catch (error) {
    next(error);
  }
});

adminContentRouter.post(
  "/upload",
  requireAuth,
  requireAdmin,
  requireCsrf,
  receiveUpload,
  async (request, response, next) => {
    try {
      const fields = uploadFieldsSchema.parse(request.body);
      if (!request.file) {
        sendApiError(response, 400, "A file is required");
        return;
      }
      const content = await uploadContent({
        type: fields.type === "EBOOK" ? ContentType.EBOOK : ContentType.VIDEO,
        title: fields.title,
        file: request.file,
      });
      response.status(201).json(content);
    } catch (error) {
      if (error instanceof ContentManagementError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    } finally {
      if (request.file?.path) {
        await rm(request.file.path, { force: true });
      }
    }
  },
);

adminContentRouter.post(
  "/:contentItemId/packages/:packageLevel",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const params = packageParamsSchema.parse(request.params);
      response
        .status(201)
        .json(await assignContentToPackage(params.contentItemId, params.packageLevel));
    } catch (error) {
      if (error instanceof ContentManagementError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminContentRouter.delete(
  "/:contentItemId/packages/:packageLevel",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const params = packageParamsSchema.parse(request.params);
      await unassignContentFromPackage(params.contentItemId, params.packageLevel);
      response.status(204).send();
    } catch (error) {
      if (error instanceof ContentManagementError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

memberPackagesRouter.get("/", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (authRequest.role !== "member" || !authRequest.userId) {
      sendApiError(response, 403, "Member access required");
      return;
    }
    response.json(await listMemberPackages(authRequest.userId));
  } catch (error) {
    if (error instanceof ContentManagementError) {
      sendApiError(response, error.status, error.message);
      return;
    }
    next(error);
  }
});
