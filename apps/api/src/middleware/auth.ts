import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { sendApiError } from "./error.js";

export interface AuthRequest extends Request {
  userId?: string;
  adminId?: string;
  role?: "member" | "admin";
}

export function requireAuth(request: AuthRequest, response: Response, next: NextFunction) {
  const authorization = request.headers.authorization;
  const bearerToken = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
  const cookieToken = request.cookies.access_token as string | undefined;
  const token = bearerToken ?? cookieToken;
  if (!token) {
    sendApiError(response, 401, "Access token required");
    return;
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_ACCESS_SECRET!) as JwtPayload;
    if (!payload.sub || (payload.role !== "member" && payload.role !== "admin")) {
      sendApiError(response, 401, "Invalid access token");
      return;
    }
    if (payload.role === "admin") {
      request.adminId = payload.sub;
    } else {
      request.userId = payload.sub;
    }
    request.role = payload.role;
    next();
  } catch {
    sendApiError(response, 401, "Invalid or expired access token");
  }
}

export function requireAdmin(request: AuthRequest, response: Response, next: NextFunction) {
  if (request.role !== "admin" || !request.adminId) {
    sendApiError(response, 403, "Admin access required");
    return;
  }
  next();
}
