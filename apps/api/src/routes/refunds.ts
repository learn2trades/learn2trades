import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireAdmin, type AuthRequest } from "../middleware/auth.js";
import { requireCsrf } from "../middleware/csrf.js";
import { sendApiError } from "../middleware/error.js";
import {
  acceptPackageRefund,
  declinePackageRefund,
  getMemberRefundSummary,
  listAdminRefunds,
  RefundError,
  requestPackageRefund,
} from "../services/refunds.js";

export const memberRefundRouter = Router();
export const adminRefundRouter = Router();

const orderParamsSchema = z.object({ orderId: z.string().min(1).max(30) });
const refundParamsSchema = z.object({ refundId: z.string().min(1).max(30) });
const declineBodySchema = z.object({ reason: z.string().trim().min(1).max(500) });

function isMember(request: AuthRequest, response: import("express").Response) {
  if (request.role !== "member" || !request.userId) {
    sendApiError(response, 403, "Member access required");
    return false;
  }
  return true;
}

function getIdempotencyKey(request: import("express").Request) {
  const value = request.header("Idempotency-Key")?.trim();
  if (!value || value.length > 100) {
    throw new RefundError(400, "A valid Idempotency-Key header is required");
  }
  return value;
}

memberRefundRouter.get("/", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (!isMember(authRequest, response)) return;
    response.json(await getMemberRefundSummary(authRequest.userId!));
  } catch (error) {
    if (error instanceof RefundError) {
      sendApiError(response, error.status, error.message);
      return;
    }
    next(error);
  }
});

memberRefundRouter.post("/:orderId", requireAuth, requireCsrf, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (!isMember(authRequest, response)) return;
    const { orderId } = orderParamsSchema.parse(request.params);
    const result = await requestPackageRefund(
      authRequest.userId!,
      orderId,
      getIdempotencyKey(request),
    );
    response.status(result.replayed ? 200 : 202).json(result);
  } catch (error) {
    if (error instanceof RefundError) {
      sendApiError(response, error.status, error.message);
      return;
    }
    next(error);
  }
});

adminRefundRouter.get("/", requireAuth, requireAdmin, async (_request, response, next) => {
  try {
    response.json(await listAdminRefunds());
  } catch (error) {
    next(error);
  }
});

adminRefundRouter.post(
  "/:refundId/accept",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const { refundId } = refundParamsSchema.parse(request.params);
      response.json(await acceptPackageRefund(refundId, adminRequest.adminId!));
    } catch (error) {
      if (error instanceof RefundError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminRefundRouter.post(
  "/:refundId/decline",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const { refundId } = refundParamsSchema.parse(request.params);
      const { reason } = declineBodySchema.parse(request.body);
      response.json(await declinePackageRefund(refundId, adminRequest.adminId!, reason));
    } catch (error) {
      if (error instanceof RefundError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);
