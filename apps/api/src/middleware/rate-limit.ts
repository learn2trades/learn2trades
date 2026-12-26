import type { NextFunction, Request, RequestHandler, Response } from "express";
import { sendApiError } from "./error.js";

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  now?: () => number;
}): RequestHandler & { reset: () => void } {
  const entries = new Map<string, RateLimitEntry>();
  const now = options.now ?? Date.now;

  const handler = (request: Request, response: Response, next: NextFunction) => {
    const currentTime = now();
    const key = request.ip ?? request.socket.remoteAddress ?? "unknown";
    let entry = entries.get(key);
    if (!entry || entry.resetAt <= currentTime) {
      entry = { count: 0, resetAt: currentTime + options.windowMs };
      entries.set(key, entry);
    }

    entry.count += 1;
    response.setHeader(
      "Retry-After",
      String(Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000))),
    );
    if (entry.count > options.limit) {
      sendApiError(response, 429, "Too many requests. Please try again later.");
      return;
    }
    next();
  };
  return Object.assign(handler, {
    reset: () => {
      entries.clear();
    },
  });
}
