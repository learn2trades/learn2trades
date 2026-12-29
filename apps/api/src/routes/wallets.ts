import { Router } from "express";
import { rm } from "node:fs/promises";
import multer from "multer";
import os from "node:os";
import { z } from "zod";
import { requireAuth, requireAdmin, type AuthRequest } from "../middleware/auth.js";
import { requireCsrf } from "../middleware/csrf.js";
import { sendApiError } from "../middleware/error.js";
import {
  acceptWithdrawal,
  activatePackage,
  adminActivatePackage,
  approveQrTopUp,
  declineWithdrawal,
  getAdminDashboard,
  getCurrentCompanyPaymentQr,
  findActivationTarget,
  getWalletSummary,
  listCompanyPaymentQrHistory,
  listAdminQrTopUps,
  listAdminWithdrawals,
  MAX_COMPANY_QR_BYTES,
  MAX_TOPUP_SCREENSHOT_BYTES,
  readCompanyPaymentQrImage,
  readTopUpScreenshot,
  rejectQrTopUp,
  requestWithdrawal,
  submitQrTopUp,
  transferWithdrawToMain,
  updateCompanyPaymentQr,
  WalletError,
} from "../services/wallets.js";

export const memberWalletRouter = Router();
export const adminWalletRouter = Router();

const receiveScreenshotFile = multer({
  dest: os.tmpdir(),
  limits: { fileSize: MAX_TOPUP_SCREENSHOT_BYTES, files: 1, fields: 2, fieldSize: 2048 },
}).single("screenshot");

const receiveCompanyQrFile = multer({
  dest: os.tmpdir(),
  limits: { fileSize: MAX_COMPANY_QR_BYTES, files: 1, fields: 6, fieldSize: 2048 },
}).single("qrImage");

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
    throw new WalletError(400, "A valid Idempotency-Key header is required");
  }
  return value;
}

function receiveScreenshot(
  request: import("express").Request,
  response: import("express").Response,
  next: import("express").NextFunction,
) {
  receiveScreenshotFile(request, response, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      sendApiError(
        response,
        error.code === "LIMIT_FILE_SIZE" ? 413 : 400,
        error.code === "LIMIT_FILE_SIZE" ? "Screenshot must be 10 MB or smaller" : error.message,
      );
      return;
    }
    next(error);
  });
}

function receiveCompanyQrUpload(
  request: import("express").Request,
  response: import("express").Response,
  next: import("express").NextFunction,
) {
  receiveCompanyQrFile(request, response, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      sendApiError(
        response,
        error.code === "LIMIT_FILE_SIZE" ? 413 : 400,
        error.code === "LIMIT_FILE_SIZE"
          ? "Company QR image must be 2 MB or smaller"
          : error.message,
      );
      return;
    }
    next(error);
  });
}

const amountSchema = z.object({
  amountPaise: z.coerce.number().int().min(1).max(4_294_967_295),
});

memberWalletRouter.get("/", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (!isMember(authRequest, response)) return;
    response.json(await getWalletSummary(authRequest.userId!));
  } catch (error) {
    if (error instanceof WalletError) {
      sendApiError(response, error.status, error.message);
      return;
    }
    next(error);
  }
});

memberWalletRouter.get("/company-qr", requireAuth, async (_request, response, next) => {
  try {
    response.json(await getCurrentCompanyPaymentQr());
  } catch (error) {
    if (error instanceof WalletError) {
      sendApiError(response, error.status, error.message);
      return;
    }
    next(error);
  }
});

memberWalletRouter.get("/company-qr/image", requireAuth, async (_request, response, next) => {
  try {
    const image = await readCompanyPaymentQrImage();
    response
      .type(image.contentType)
      .set("Cache-Control", "private, no-store")
      .set("X-Content-Type-Options", "nosniff")
      .send(image.bytes);
  } catch (error) {
    if (error instanceof WalletError) {
      sendApiError(response, error.status, error.message);
      return;
    }
    next(error);
  }
});

memberWalletRouter.post(
  "/qr-top-ups",
  requireAuth,
  requireCsrf,
  receiveScreenshot,
  async (request, response, next) => {
    try {
      const authRequest = request as AuthRequest;
      if (!isMember(authRequest, response)) return;
      const input = z
        .object({
          amountPaise: z.coerce.number().int().min(1).max(4_294_967_295),
          utr: z.string().regex(/^[A-Za-z0-9]{12,22}$/, "Payment reference must contain 12 to 22 letters or digits"),
        })
        .parse(request.body);
      if (!request.file) {
        sendApiError(response, 400, "A payment screenshot is required");
        return;
      }
      response.status(201).json(
        await submitQrTopUp({
          userId: authRequest.userId!,
          ...input,
          screenshot: request.file,
        }),
      );
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    } finally {
      const file = (request as import("express").Request & { file?: { path: string } }).file;
      if (file?.path) {
        await rm(file.path, { force: true });
      }
    }
  },
);

memberWalletRouter.post(
  "/transfers/withdraw-to-main",
  requireAuth,
  requireCsrf,
  async (request, response, next) => {
    try {
      const authRequest = request as AuthRequest;
      if (!isMember(authRequest, response)) return;
      const { amountPaise } = amountSchema.parse(request.body);
      response.json(
        await transferWithdrawToMain(authRequest.userId!, amountPaise, getIdempotencyKey(request)),
      );
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

memberWalletRouter.post(
  "/withdrawal-requests",
  requireAuth,
  requireCsrf,
  async (request, response, next) => {
    try {
      const authRequest = request as AuthRequest;
      if (!isMember(authRequest, response)) return;
      const { amountPaise } = amountSchema.parse(request.body);
      response
        .status(201)
        .json(
          await requestWithdrawal(authRequest.userId!, amountPaise, getIdempotencyKey(request)),
        );
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

memberWalletRouter.get(
  "/activation-target/:userId",
  requireAuth,
  async (request, response, next) => {
    try {
      const authRequest = request as AuthRequest;
      if (!isMember(authRequest, response)) return;
      const userId = z.string().trim().min(1).max(9).parse(request.params.userId);
      response.json(await findActivationTarget(userId));
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

memberWalletRouter.post(
  "/activations",
  requireAuth,
  requireCsrf,
  async (request, response, next) => {
    try {
      const authRequest = request as AuthRequest;
      if (!isMember(authRequest, response)) return;
      const input = z
        .object({ recipientUserId: z.string().trim().min(1).max(9) })
        .parse(request.body);
      response
        .status(201)
        .json(
          await activatePackage(
            authRequest.userId!,
            input.recipientUserId,
            getIdempotencyKey(request),
          ),
        );
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminWalletRouter.get("/", requireAuth, requireAdmin, async (_request, response, next) => {
  try {
    response.json(await listAdminQrTopUps());
  } catch (error) {
    next(error);
  }
});

adminWalletRouter.get(
  "/company-qr",
  requireAuth,
  requireAdmin,
  async (_request, response, next) => {
    try {
      response.json(await listCompanyPaymentQrHistory());
    } catch (error) {
      next(error);
    }
  },
);

adminWalletRouter.get(
  "/company-qr/:id/image",
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    try {
      const id = z.coerce.number().int().positive().parse(request.params.id);
      const image = await readCompanyPaymentQrImage(id);
      response
        .type(image.contentType)
        .set("Cache-Control", "private, no-store")
        .set("X-Content-Type-Options", "nosniff")
        .send(image.bytes);
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminWalletRouter.post(
  "/company-qr",
  requireAuth,
  requireAdmin,
  requireCsrf,
  receiveCompanyQrUpload,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const { password, payeeName, upiId, bankName, bankAccountNumber, bankIfsc } = z
        .object({
          password: z.string().min(1).max(512),
          payeeName: z.string().trim().min(1).max(160),
          upiId: z.string().trim().min(1).max(255),
        bankName: z.string().trim().max(160).optional().default(""),
        bankAccountNumber: z.string().trim().max(18).optional().default(""),
        bankIfsc: z.string().trim().max(11).optional().default(""),
        })
        .parse(request.body);
      if (!request.file) {
        sendApiError(response, 400, "A company QR image is required");
        return;
      }
      response.status(201).json(
        await updateCompanyPaymentQr({
          adminId: adminRequest.adminId!,
          password,
          payeeName,
          upiId,
          bankName,
          bankAccountNumber,
          bankIfsc,
          image: request.file,
        }),
      );
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    } finally {
      const file = (request as import("express").Request & { file?: { path: string } }).file;
      if (file?.path) {
        await rm(file.path, { force: true });
      }
    }
  },
);

adminWalletRouter.get(
  "/qr-top-ups/:id/screenshot",
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    try {
      const id = z.string().min(1).max(30).parse(request.params.id);
      const screenshot = await readTopUpScreenshot(id);
      response
        .type(screenshot.contentType)
        .set("Cache-Control", "private, no-store")
        .send(screenshot.bytes);
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminWalletRouter.post(
  "/qr-top-ups/:id/approve",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const id = z.string().min(1).max(30).parse(request.params.id);
      const { reason } = z
        .object({ reason: z.string().trim().min(1).max(500) })
        .parse(request.body);
      response.json(await approveQrTopUp(id, adminRequest.adminId!, reason));
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminWalletRouter.post(
  "/qr-top-ups/:id/reject",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const id = z.string().min(1).max(30).parse(request.params.id);
      const { reason } = z
        .object({ reason: z.string().trim().min(1).max(500) })
        .parse(request.body);
      response.json(await rejectQrTopUp(id, adminRequest.adminId!, reason));
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminWalletRouter.get("/dashboard", requireAuth, requireAdmin, async (_request, response, next) => {
  try {
    response.json(await getAdminDashboard());
  } catch (error) {
    next(error);
  }
});

adminWalletRouter.get(
  "/activation-target/:userId",
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    try {
      const userId = z.string().trim().min(1).max(9).parse(request.params.userId);
      response.json(await findActivationTarget(userId));
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminWalletRouter.post(
  "/activations",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const input = z
        .object({
          recipientUserId: z.string().trim().min(1).max(9),
          paymentReference: z.string().trim().regex(/^[A-Za-z0-9]{12,22}$/),
          remarks: z.string().trim().min(1).max(500),
          password: z.string().min(1).max(512),
        })
        .parse(request.body);
      response.status(201).json(
        await adminActivatePackage(
          adminRequest.adminId!,
          input.recipientUserId,
          input.paymentReference,
          input.remarks,
          input.password,
          getIdempotencyKey(request),
        ),
      );
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminWalletRouter.get("/withdrawals", requireAuth, requireAdmin, async (_request, response, next) => {
  try {
    response.json(await listAdminWithdrawals());
  } catch (error) {
    next(error);
  }
});

adminWalletRouter.post(
  "/withdrawals/:id/accept",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const id = z.string().trim().min(1).max(30).parse(request.params.id);
      const input = z
        .object({
          paymentMode: z.enum(["Bank", "UPI Number", "UPI ID"]),
          adjustPaise: z.coerce.number().int().min(0).optional(),
          remarks: z.string().trim().max(500).optional(),
        })
        .parse(request.body);
      response.json(
        await acceptWithdrawal(id, adminRequest.adminId!, {
          ...input,
          remarks: input.remarks,
        }),
      );
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);

adminWalletRouter.post(
  "/withdrawals/:id/decline",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const id = z.string().trim().min(1).max(30).parse(request.params.id);
      const { remarks } = z
        .object({ remarks: z.string().trim().min(1).max(500) })
        .parse(request.body);
      response.json(await declineWithdrawal(id, adminRequest.adminId!, remarks));
    } catch (error) {
      if (error instanceof WalletError) {
        sendApiError(response, error.status, error.message);
        return;
      }
      next(error);
    }
  },
);
