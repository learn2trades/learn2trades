import { createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { sendApiError } from "../middleware/error.js";
import { requireAuth } from "../middleware/auth.js";
import { releaseDueBonuses } from "../services/wallets.js";
import { processDueRefundNotifications } from "../services/refunds.js";
import { processMatrixPlacements } from "../services/matrix.js";

export const jobsRouter = Router();

function hasCronSecret(request: import("express").Request) {
  const expected = process.env.CRON_SECRET;
  const authorization = request.header("Authorization");
  if (!expected || expected.length < 32 || !authorization?.startsWith("Bearer ")) {
    return false;
  }
  const received = authorization.slice("Bearer ".length);
  const expectedDigest = createHash("sha256").update(expected).digest();
  const receivedDigest = createHash("sha256").update(received).digest();
  return timingSafeEqual(expectedDigest, receivedDigest);
}

const createJobSchema = z.object({
  type: z.string().trim().min(1).max(100),
  payload: z.record(z.string(), z.unknown()).default({}),
  availableAt: z.coerce.date().optional(),
  uniqueKey: z.string().trim().min(1).max(191),
});

jobsRouter.post("/release-bonuses", async (request, response, next) => {
  if (!hasCronSecret(request)) {
    sendApiError(response, 401, "Cron authorization required");
    return;
  }
  try {
    response.json({ released: await releaseDueBonuses() });
  } catch (error) {
    next(error);
  }
});

jobsRouter.post("/process-refund-notifications", async (request, response, next) => {
  if (!hasCronSecret(request)) {
    sendApiError(response, 401, "Cron authorization required");
    return;
  }
  try {
    response.json({ sent: await processDueRefundNotifications() });
  } catch (error) {
    next(error);
  }
});

jobsRouter.post("/place-matrix", async (request, response, next) => {
  if (!hasCronSecret(request)) {
    sendApiError(response, 401, "Cron authorization required");
    return;
  }
  try {
    response.json(await processMatrixPlacements());
  } catch (error) {
    next(error);
  }
});

jobsRouter.post("/", requireAuth, async (request, response, next) => {
  try {
    const input = createJobSchema.parse(request.body);
    const job = await prisma.job.create({
      data: {
        type: input.type,
        payload: input.payload as Prisma.InputJsonObject,
        runAt: input.availableAt,
        uniqueKey: input.uniqueKey,
      },
    });
    response.status(201).json(job);
  } catch (error) {
    next(error);
  }
});
