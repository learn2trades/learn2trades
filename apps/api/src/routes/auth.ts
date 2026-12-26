import { randomBytes } from "node:crypto";
import argon2 from "argon2";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { UserStatus } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { sendApiError } from "../middleware/error.js";
import { createRateLimiter } from "../middleware/rate-limit.js";
import { requireAuth, requireAdmin, type AuthRequest } from "../middleware/auth.js";
import {
  findActiveReferralSponsor,
  InvalidRegistrationError,
  ReferralUnavailableError,
  registerMember,
} from "../services/registration.js";
import { registrationMailer } from "../services/registration-mailer.js";
import { generateTotpSecret, getTotpCounter, hashToken } from "../services/auth.js";
import { passwordResetMailer } from "../services/password-reset-mailer.js";
import { isAdminTotpRequired } from "../config/environment.js";

export const authRouter = Router();
const referralLookupRateLimit = createRateLimiter({ limit: 30, windowMs: 60_000 });
const registrationRateLimit = createRateLimiter({ limit: 5, windowMs: 15 * 60_000 });
const loginRateLimit = createRateLimiter({ limit: 10, windowMs: 15 * 60_000 });
const resetRateLimit = createRateLimiter({ limit: 5, windowMs: 15 * 60_000 });

export function resetAuthLoginRateLimit() {
  loginRateLimit.reset();
  resetRateLimit.reset();
}

function accessToken(id: string, role: "member" | "admin") {
  return jwt.sign({ sub: id, role }, process.env.JWT_ACCESS_SECRET!, {
    expiresIn: "15m",
  });
}

function secureCookieOptions(maxAge?: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    ...(maxAge === undefined ? {} : { maxAge }),
  };
}

function refreshCookieOptions(remember: boolean) {
  return {
    ...secureCookieOptions(remember ? 30 * 24 * 60 * 60 * 1000 : undefined),
    path: "/",
  };
}

async function issueRefreshToken(
  id: string,
  role: "member" | "admin",
  remember: boolean,
  response: import("express").Response,
) {
  const token = randomBytes(48).toString("base64url");
  const tokenHash = hashToken(token);
  await prisma.session.create({
    data: {
      tokenHash,
      ...(role === "member" ? { userId: id } : { adminId: id }),
      expiresAt: new Date(Date.now() + (remember ? 30 * 24 * 60 * 60 * 1000 : 15 * 60 * 1000)),
    },
  });
  response.cookie("refresh_token", token, refreshCookieOptions(remember));
}

function issueAccessCookie(
  id: string,
  role: "member" | "admin",
  response: import("express").Response,
) {
  response.cookie("access_token", accessToken(id, role), secureCookieOptions(15 * 60 * 1000));
}

function csrfCookieOptions() {
  return {
    httpOnly: false,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: 15 * 60 * 1000,
  };
}

function requireCsrf(
  request: import("express").Request,
  response: import("express").Response,
  next: import("express").NextFunction,
) {
  const cookieToken = request.cookies.csrf_token as string | undefined;
  const headerToken = request.headers["x-csrf-token"];
  if (!cookieToken || typeof headerToken !== "string" || cookieToken !== headerToken) {
    sendApiError(response, 403, "Invalid CSRF token");
    return;
  }
  next();
}

authRouter.get("/referrals/:code", referralLookupRateLimit, async (request, response, next) => {
  try {
    const code = request.params.code;
    const sponsor = await findActiveReferralSponsor(typeof code === "string" ? code : "");
    if (!sponsor) {
      sendApiError(response, 404, "Referral link is invalid or inactive");
      return;
    }
    response.json(sponsor);
  } catch (error) {
    next(error);
  }
});

authRouter.post("/register", registrationRateLimit, async (request, response, next) => {
  try {
    const user = await registerMember(request.body);
    let emailDelivery: "sent" | "simulated" | "failed" = registrationMailer.mode;
    try {
      await registrationMailer.sendUserId(user.email, user.userId);
    } catch (error) {
      emailDelivery = "failed";
      console.error(
        JSON.stringify({
          event: "registration_email_failed",
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    }
    response.status(201).json({ userId: user.userId, emailDelivery });
  } catch (error) {
    if (error instanceof InvalidRegistrationError) {
      sendApiError(response, 400, error.message);
      return;
    }
    if (error instanceof ReferralUnavailableError) {
      sendApiError(response, 404, "Referral link is invalid or inactive");
      return;
    }
    next(error);
  }
});

authRouter.get("/csrf", (_request, response) => {
  const token = randomBytes(32).toString("base64url");
  response.cookie("csrf_token", token, csrfCookieOptions());
  response.json({ csrfToken: token });
});

const loginSchema = z.object({
  loginId: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(512),
  rememberMe: z.boolean().optional().default(false),
  totpCode: z
    .string()
    .regex(/^\d{6}$/, "Enter the six-digit TOTP code")
    .optional(),
  totpSecret: z
    .string()
    .regex(/^[A-Z2-7]{16,64}$/)
    .optional(),
});

authRouter.post("/login", requireCsrf, loginRateLimit, async (request, response, next) => {
  try {
    const input = loginSchema.parse(request.body);
    const memberLogin = /^LT\d/i.test(input.loginId);

    if (memberLogin) {
      const user = await prisma.user.findUnique({ where: { userId: input.loginId } });
      if (!user || !(await argon2.verify(user.passwordHash, input.password))) {
        sendApiError(response, 401, "Invalid login ID or password");
        return;
      }
      if (user.status !== UserStatus.ACTIVE) {
        sendApiError(response, 403, "Account is inactive");
        return;
      }
      if (user.mustChangePassword) {
        const challenge = jwt.sign(
          { sub: user.id, role: "member", purpose: "password_change" },
          process.env.JWT_ACCESS_SECRET!,
          { expiresIn: "5m" },
        );
        response.json({ status: "password_change_required", role: "member", challenge });
        return;
      }
      await prisma.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      issueAccessCookie(user.id, "member", response);
      await issueRefreshToken(user.id, "member", input.rememberMe, response);
      response.json({
        status: "ok",
        role: "member",
        mustChangePassword: false,
        twoFactorRequired: false,
      });
      return;
    }

    const admin = await prisma.admin.findUnique({ where: { loginId: input.loginId } });
    if (!admin || !(await argon2.verify(admin.passwordHash, input.password))) {
      sendApiError(response, 401, "Invalid login ID or password");
      return;
    }
    if (admin.mustChangePassword) {
      const challenge = jwt.sign(
        { sub: admin.id, role: "admin", purpose: "password_change" },
        process.env.JWT_ACCESS_SECRET!,
        { expiresIn: "5m" },
      );
      response.json({ status: "password_change_required", role: "admin", challenge });
      return;
    }
    if (!isAdminTotpRequired(process.env)) {
      await prisma.session.updateMany({
        where: { adminId: admin.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      issueAccessCookie(admin.id, "admin", response);
      await issueRefreshToken(admin.id, "admin", input.rememberMe, response);
      response.json({
        status: "ok",
        role: "admin",
        mustChangePassword: false,
        twoFactorRequired: false,
      });
      return;
    }
    if (!admin.totpSecret) {
      if (!input.totpCode) {
        const secret = generateTotpSecret();
        response.json({
          status: "totp_setup_required",
          secret,
          otpauthUrl: `otpauth://totp/Learn2Trades:${encodeURIComponent(admin.loginId)}?secret=${secret}&issuer=Learn2Trades`,
        });
        return;
      }
      const setupSecret = input.totpSecret;
      const setupCounter = setupSecret ? getTotpCounter(setupSecret, input.totpCode) : null;
      if (!setupSecret || setupCounter === null) {
        sendApiError(response, 401, "Invalid TOTP setup code");
        return;
      }
      await prisma.admin.update({
        where: { id: admin.id },
        data: { totpSecret: setupSecret, totpLastCounter: setupCounter },
      });
    } else {
      if (!input.totpCode) {
        sendApiError(response, 401, "Valid TOTP code required");
        return;
      }
      const counter = getTotpCounter(admin.totpSecret, input.totpCode);
      if (
        counter === null ||
        (admin.totpLastCounter !== null && counter <= admin.totpLastCounter)
      ) {
        sendApiError(response, 401, "Valid TOTP code required or code already used");
        return;
      }
      await prisma.admin.update({
        where: { id: admin.id },
        data: { totpLastCounter: counter },
      });
    }

    await prisma.session.updateMany({
      where: { adminId: admin.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    issueAccessCookie(admin.id, "admin", response);
    await issueRefreshToken(admin.id, "admin", input.rememberMe, response);
    response.json({
      status: "ok",
      role: "admin",
      mustChangePassword: false,
      twoFactorRequired: true,
    });
  } catch (error) {
    next(error);
  }
});

const changePasswordSchema = z
  .object({
    challenge: z.string().min(1),
    password: z.string().min(8).max(512),
    confirmPassword: z.string().min(8).max(512),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match",
  });

authRouter.post("/change-password", requireCsrf, async (request, response, next) => {
  try {
    const input = changePasswordSchema.parse(request.body);
    const payload = jwt.verify(input.challenge, process.env.JWT_ACCESS_SECRET!) as jwt.JwtPayload;
    if (
      payload.purpose !== "password_change" ||
      (payload.role !== "member" && payload.role !== "admin") ||
      !payload.sub
    ) {
      sendApiError(response, 401, "Invalid password-change challenge");
      return;
    }
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    if (payload.role === "member") {
      await prisma.user.update({
        where: { id: payload.sub },
        data: { passwordHash, mustChangePassword: false },
      });
      await prisma.session.updateMany({
        where: { userId: payload.sub, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      issueAccessCookie(payload.sub, "member", response);
      await issueRefreshToken(payload.sub, "member", false, response);
    } else {
      await prisma.admin.update({
        where: { id: payload.sub },
        data: { passwordHash, mustChangePassword: false },
      });
      await prisma.session.updateMany({
        where: { adminId: payload.sub, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      response.clearCookie("access_token", secureCookieOptions());
      response.clearCookie("refresh_token", refreshCookieOptions(false));
    }
    response.status(200).json({
      status: "password_changed",
      role: payload.role,
    });
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      sendApiError(response, 401, "Invalid or expired password-change challenge");
      return;
    }
    next(error);
  }
});

authRouter.post("/refresh", requireCsrf, async (request, response, next) => {
  try {
    const token = request.cookies.refresh_token as string | undefined;
    if (!token) {
      sendApiError(response, 401, "Refresh token required");
      return;
    }
    const tokenHash = hashToken(token);
    const record = await prisma.session.findUnique({ where: { tokenHash } });
    if (
      !record ||
      (!record.userId && !record.adminId) ||
      record.revokedAt ||
      record.expiresAt <= new Date()
    ) {
      sendApiError(response, 401, "Invalid refresh token");
      return;
    }
    await prisma.session.update({
      where: { id: record.id },
      data: { revokedAt: new Date() },
    });
    const remember = record.expiresAt.getTime() - record.createdAt.getTime() > 60 * 60 * 1000;
    if (record.userId) {
      await issueRefreshToken(record.userId, "member", remember, response);
      issueAccessCookie(record.userId, "member", response);
      response.json({ role: "member" });
      return;
    }
    if (record.adminId) {
      await issueRefreshToken(record.adminId, "admin", remember, response);
      issueAccessCookie(record.adminId, "admin", response);
      response.json({ role: "admin" });
    }
  } catch (error) {
    next(error);
  }
});

authRouter.post("/logout", requireCsrf, async (request, response) => {
  const token = request.cookies.refresh_token as string | undefined;
  if (token) {
    const tokenHash = hashToken(token);
    await prisma.session.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  response.clearCookie("access_token", secureCookieOptions());
  response.clearCookie("refresh_token", refreshCookieOptions(false));
  response.status(204).send();
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
});

authRouter.post(
  "/forgot-password",
  resetRateLimit,
  requireCsrf,
  async (request, response, next) => {
    try {
      const input = forgotPasswordSchema.parse(request.body);
      const users = await prisma.user.findMany({
        where: { email: input.email },
        select: { id: true, userId: true, email: true },
      });
      for (const user of users) {
        const token = randomBytes(48).toString("base64url");
        const tokenHash = hashToken(token);
        await prisma.passwordResetToken.create({
          data: {
            tokenHash,
            userId: user.id,
            expiresAt: new Date(Date.now() + 30 * 60 * 1000),
          },
        });
        const baseUrl = process.env.FRONTEND_URL ?? "http://localhost:3000";
        const link = `${baseUrl.replace(/\/$/, "")}/login?reset=${encodeURIComponent(token)}`;
        await passwordResetMailer.sendResetLink(user.email, user.userId, link);
      }
      response.json({
        status: "ok",
        message: "If the e-mail is registered, reset links have been sent.",
      });
    } catch (error) {
      next(error);
    }
  },
);

const resetPasswordSchema = z
  .object({
    token: z.string().min(1),
    password: z.string().min(8).max(512),
    confirmPassword: z.string().min(8).max(512),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match",
  });

authRouter.post("/reset-password", resetRateLimit, requireCsrf, async (request, response, next) => {
  try {
    const input = resetPasswordSchema.parse(request.body);
    const tokenHash = hashToken(input.token);
    const record = await prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (!record || record.usedAt || record.expiresAt <= new Date()) {
      sendApiError(response, 400, "Reset link is invalid or expired");
      return;
    }
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    await prisma.$transaction(async (transaction) => {
      const now = new Date();
      const claimed = await transaction.passwordResetToken.updateMany({
        where: {
          id: record.id,
          usedAt: null,
          expiresAt: { gt: now },
        },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) {
        throw new Error("RESET_TOKEN_REUSED");
      }
      await transaction.user.update({
        where: { id: record.userId },
        data: { passwordHash, mustChangePassword: false },
      });
      await transaction.passwordResetToken.updateMany({
        where: { userId: record.userId, usedAt: null, id: { not: record.id } },
        data: { usedAt: now },
      });
      await transaction.session.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
    response.clearCookie("access_token", secureCookieOptions());
    response.clearCookie("refresh_token", refreshCookieOptions(false));
    response.json({ status: "password_reset" });
  } catch (error) {
    if (error instanceof Error && error.message === "RESET_TOKEN_REUSED") {
      sendApiError(response, 400, "Reset link is invalid or expired");
      return;
    }
    next(error);
  }
});

authRouter.get("/me", requireAuth, async (request: AuthRequest, response, next) => {
  try {
    if (request.role === "member" && request.userId) {
      const user = await prisma.user.findUnique({
        where: { id: request.userId },
        select: { id: true, userId: true },
      });
      if (!user) {
        sendApiError(response, 401, "Invalid access token");
        return;
      }
      response.json({ role: "member", userId: user.id, loginId: user.userId });
      return;
    }
    if (request.role === "admin" && request.adminId) {
      const admin = await prisma.admin.findUnique({
        where: { id: request.adminId },
        select: { id: true, loginId: true },
      });
      if (!admin) {
        sendApiError(response, 401, "Invalid access token");
        return;
      }
      response.json({ role: "admin", adminId: admin.id, loginId: admin.loginId });
      return;
    }
    sendApiError(response, 401, "Invalid access token");
  } catch (error) {
    next(error);
  }
});

authRouter.get("/admin-only-check", requireAuth, requireAdmin, (_request, response) => {
  response.json({ status: "admin" });
});
