import type { NextFunction, Request, Response } from "express";
import { sendApiError } from "./error.js";

export function requireCsrf(request: Request, response: Response, next: NextFunction) {
  const cookieToken = request.cookies.csrf_token as string | undefined;
  const headerToken = request.headers["x-csrf-token"];
  if (!cookieToken || typeof headerToken !== "string" || cookieToken !== headerToken) {
    sendApiError(response, 403, "Invalid CSRF token");
    return;
  }
  next();
}
