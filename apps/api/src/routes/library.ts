import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import { requireCsrf } from "../middleware/csrf.js";
import { sendApiError } from "../middleware/error.js";
import { LibraryError, listMemberLibrary, requestLibraryAccess } from "../services/library.js";

export const memberLibraryRouter = Router();

const contentParamsSchema = z.object({ contentItemId: z.string().min(1).max(30) });
const accessBodySchema = z.object({ confirm: z.boolean().default(false) });

function requireMember(request: AuthRequest, response: import("express").Response) {
  if (request.role !== "member" || !request.userId) {
    sendApiError(response, 403, "Member access required");
    return null;
  }
  return request.userId;
}

memberLibraryRouter.get("/", requireAuth, async (request, response, next) => {
  const userId = requireMember(request as AuthRequest, response);
  if (!userId) return;
  try {
    response.json(await listMemberLibrary(userId));
  } catch (error) {
    next(error);
  }
});

memberLibraryRouter.post(
  "/:contentItemId/access",
  requireAuth,
  requireCsrf,
  async (request, response, next) => {
    const userId = requireMember(request as AuthRequest, response);
    if (!userId) return;
    try {
      const { contentItemId } = contentParamsSchema.parse(request.params);
      const { confirm } = accessBodySchema.parse(request.body);
      response.json(await requestLibraryAccess(userId, contentItemId, confirm));
    } catch (error) {
      if (error instanceof LibraryError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);
