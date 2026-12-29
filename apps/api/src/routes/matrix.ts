import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireAdmin, type AuthRequest } from "../middleware/auth.js";
import { sendApiError } from "../middleware/error.js";
import {
  getMatrixNodeChildren,
  getMatrixQueueHold,
  getMatrixTreeLevel,
  getMatrixTreeSummary,
  MatrixError,
  searchMatrixTree,
} from "../services/matrix.js";

export const memberMatrixRouter = Router();
export const adminMatrixRouter = Router();

const tierParamsSchema = z.object({ tier: z.coerce.number().int().min(1).max(4) });
const levelParamsSchema = tierParamsSchema.extend({
  depth: z.coerce.number().int().min(0).max(1000),
});
const nodeParamsSchema = tierParamsSchema.extend({ nodeId: z.string().min(1).max(30) });
const searchQuerySchema = z.object({
  userId: z
    .string()
    .trim()
    .regex(/^LT\d{7}$/),
});

function isMember(request: AuthRequest, response: import("express").Response) {
  if (request.role !== "member" || !request.userId) {
    sendApiError(response, 403, "Member access required");
    return false;
  }
  return true;
}

function respondWithMatrixError(
  error: unknown,
  response: import("express").Response,
  next: import("express").NextFunction,
) {
  if (error instanceof MatrixError) {
    sendApiError(response, error.status, error.message);
    return;
  }
  next(error);
}

memberMatrixRouter.get("/:tier", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (!isMember(authRequest, response)) return;
    const { tier } = tierParamsSchema.parse(request.params);
    response.json(await getMatrixTreeSummary(tier, authRequest.userId));
  } catch (error) {
    respondWithMatrixError(error, response, next);
  }
});

memberMatrixRouter.get("/:tier/levels/:depth", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (!isMember(authRequest, response)) return;
    const { tier, depth } = levelParamsSchema.parse(request.params);
    response.json(await getMatrixTreeLevel(tier, depth, authRequest.userId));
  } catch (error) {
    respondWithMatrixError(error, response, next);
  }
});

memberMatrixRouter.get(
  "/:tier/nodes/:nodeId/children",
  requireAuth,
  async (request, response, next) => {
    try {
      const authRequest = request as AuthRequest;
      if (!isMember(authRequest, response)) return;
      const { tier, nodeId } = nodeParamsSchema.parse(request.params);
      response.json(await getMatrixNodeChildren(tier, nodeId, authRequest.userId));
    } catch (error) {
      respondWithMatrixError(error, response, next);
    }
  },
);

memberMatrixRouter.get("/:tier/search", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (!isMember(authRequest, response)) return;
    const { tier } = tierParamsSchema.parse(request.params);
    const { userId } = searchQuerySchema.parse(request.query);
    response.json(await searchMatrixTree(tier, userId, authRequest.userId));
  } catch (error) {
    respondWithMatrixError(error, response, next);
  }
});

adminMatrixRouter.get("/:tier", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    const { tier } = tierParamsSchema.parse(request.params);
    const [summary, queueHold] = await Promise.all([
      getMatrixTreeSummary(tier),
      getMatrixQueueHold(tier),
    ]);
    response.json({ ...summary, queueHold });
  } catch (error) {
    respondWithMatrixError(error, response, next);
  }
});

adminMatrixRouter.get(
  "/:tier/levels/:depth",
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    try {
      const { tier, depth } = levelParamsSchema.parse(request.params);
      response.json(await getMatrixTreeLevel(tier, depth));
    } catch (error) {
      respondWithMatrixError(error, response, next);
    }
  },
);

adminMatrixRouter.get(
  "/:tier/nodes/:nodeId/children",
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    try {
      const { tier, nodeId } = nodeParamsSchema.parse(request.params);
      response.json(await getMatrixNodeChildren(tier, nodeId));
    } catch (error) {
      respondWithMatrixError(error, response, next);
    }
  },
);

adminMatrixRouter.get(
  "/:tier/search",
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    try {
      const { tier } = tierParamsSchema.parse(request.params);
      const { userId } = searchQuerySchema.parse(request.query);
      response.json(await searchMatrixTree(tier, userId));
    } catch (error) {
      respondWithMatrixError(error, response, next);
    }
  },
);
