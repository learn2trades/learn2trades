import type { Request, Response } from "express";
import { createRateLimiter } from "./rate-limit";

function makeRequest(ip: string): Request {
  return { ip, socket: { remoteAddress: ip } } as Request;
}

function makeResponse() {
  const response = {
    statusCode: 200,
    headers: new Map<string, string>(),
    body: undefined as unknown,
    setHeader(name: string, value: string) {
      this.headers.set(name, value);
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(value: unknown) {
      this.body = value;
      return this;
    },
  };
  return response as unknown as Response & typeof response;
}

describe("createRateLimiter", () => {
  it("limits each client per window and permits requests after the window resets", () => {
    let currentTime = 1000;
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => currentTime });
    const next = jest.fn();
    const request = makeRequest("127.0.0.1");
    const firstResponse = makeResponse();
    limiter(request, firstResponse, next);
    expect(firstResponse.statusCode).toBe(200);
    expect(next).toHaveBeenCalledTimes(1);

    const limitedResponse = makeResponse();
    limiter(request, limitedResponse, next);
    expect(limitedResponse.statusCode).toBe(429);
    expect(next).toHaveBeenCalledTimes(1);

    currentTime += 1000;
    limiter(request, makeResponse(), next);
    expect(next).toHaveBeenCalledTimes(2);
  });
});
