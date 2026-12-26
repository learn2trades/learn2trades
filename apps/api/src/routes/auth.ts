import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../lib/prisma.js";
import { sendApiError } from "../middleware/error.js";
import { createRateLimiter } from "../middleware/rate-limit.js";
import {
  findActiveReferralSponsor,
  InvalidRegistrationError,
  ReferralUnavailableError,
  registerMember,
} from "../services/registration.js";
import { registrationMailer } from "../services/registration-mailer.js";

export const authRouter = Router();
const referralLookupRateLimit = createRateLimiter({ limit: 30, windowMs: 60_000 });
const registrationRateLimit = createRateLimiter({ limit: 5, windowMs: 15 * 60_000 });

function accessToken(userId: string) {
  return jwt.sign({ sub: userId }, process.env.JWT_ACCESS_SECRET!, {
    expiresIn: "15m",
  });
}

function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/auth",
    maxAge: 30 * 24 * 60 * 60 * 1000,
  };
}

async function issueRefreshToken(userId: string, response: import("express").Response) {
  const token = randomBytes(48).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await prisma.session.create({
    data: {
      tokenHash,
      userId,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
  });
  response.cookie("refresh_token", token, refreshCookieOptions());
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

authRouter.post("/login", (_request, response) => {
  sendApiError(response, 501, "Member and admin login will be available in Part 4");
});

authRouter.post("/refresh", async (request, response, next) => {
  try {
    const token = request.cookies.refresh_token as string | undefined;
    if (!token) {
      sendApiError(response, 401, "Refresh token required");
      return;
    }
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const record = await prisma.session.findUnique({ where: { tokenHash } });
    if (!record || !record.userId || record.revokedAt || record.expiresAt <= new Date()) {
      sendApiError(response, 401, "Invalid refresh token");
      return;
    }
    await prisma.session.update({
      where: { id: record.id },
      data: { revokedAt: new Date() },
    });
    await issueRefreshToken(record.userId, response);
    response.json({ accessToken: accessToken(record.userId) });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/logout", async (request, response) => {
  const token = request.cookies.refresh_token as string | undefined;
  if (token) {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await prisma.session.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  response.clearCookie("refresh_token", refreshCookieOptions());
  response.status(204).send();
});
