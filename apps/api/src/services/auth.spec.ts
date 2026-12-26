import { generateTotpCode, generateTotpSecret, hashToken, verifyTotp } from "./auth.js";

describe("authentication helpers", () => {
  it("generates base32 TOTP secrets and accepts matching codes", () => {
    const secret = generateTotpSecret();
    const timestamp = 1_700_000_000_000;
    const code = generateTotpCode(secret, timestamp);

    expect(secret).toMatch(/^[A-Z2-7]+$/);
    expect(verifyTotp(secret, code, timestamp)).toBe(true);
  });

  it("rejects malformed and wrong TOTP codes", () => {
    const secret = generateTotpSecret();
    const timestamp = 1_700_000_000_000;
    const correctCode = generateTotpCode(secret, timestamp);
    const wrongCode = ((Number(correctCode) + 1) % 1_000_000).toString().padStart(6, "0");
    expect(verifyTotp(secret, "12ab56", Date.now())).toBe(false);
    expect(verifyTotp(secret, wrongCode, timestamp)).toBe(false);
  });

  it("hashes refresh and reset tokens deterministically", () => {
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret-that-is-long-enough";
    expect(hashToken("one-token")).toBe(hashToken("one-token"));
    expect(hashToken("one-token")).not.toBe(hashToken("two-token"));
  });
});
