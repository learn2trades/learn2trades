import { isAdminTotpRequired, validateEnvironment } from "./environment";

describe("validateEnvironment", () => {
  const validEnvironment = {
    DATABASE_URL: "mysql://user:password@localhost:3306/learn2trades",
    JWT_ACCESS_SECRET: "a".repeat(32),
    JWT_REFRESH_SECRET: "b".repeat(32),
  };

  it("uses safe local defaults when optional settings are absent", () => {
    expect(validateEnvironment(validEnvironment)).toMatchObject({
      NODE_ENV: "development",
      PORT: 4000,
      FRONTEND_URL: "http://localhost:3000",
      REGISTRATION_ALLOWED_EMAIL_DOMAINS: "gmail.com,yahoo.com,hotmail.com,outlook.com",
      ADMIN_TOTP_ENABLED: true,
    });
  });

  it("clearly identifies missing required environment variables", () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: validEnvironment.DATABASE_URL,
        JWT_ACCESS_SECRET: validEnvironment.JWT_ACCESS_SECRET,
      }),
    ).toThrow("JWT_REFRESH_SECRET");
  });

  it("rejects malformed configuration without including secret values", () => {
    let errorMessage = "";
    try {
      validateEnvironment({
        ...validEnvironment,
        PORT: "not-a-port",
        JWT_ACCESS_SECRET: "private-value",
      });
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    }

    expect(errorMessage).toContain("PORT");
    expect(errorMessage).not.toContain("private-value");
  });

  it("accepts only a 32-byte hexadecimal KYC encryption key when configured", () => {
    expect(
      validateEnvironment({ ...validEnvironment, KYC_ENCRYPTION_KEY: "" }).KYC_ENCRYPTION_KEY,
    ).toBeUndefined();
    expect(
      validateEnvironment({
        ...validEnvironment,
        KYC_ENCRYPTION_KEY: "c".repeat(64),
      }).KYC_ENCRYPTION_KEY,
    ).toBe("c".repeat(64));
    expect(() =>
      validateEnvironment({ ...validEnvironment, KYC_ENCRYPTION_KEY: "not-a-key" }),
    ).toThrow("KYC_ENCRYPTION_KEY");
  });

  it("rejects invalid registration e-mail-domain configuration", () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        REGISTRATION_ALLOWED_EMAIL_DOMAINS: "gmail.com,invalid domain",
      }),
    ).toThrow("REGISTRATION_ALLOWED_EMAIL_DOMAINS");
  });

  it("validates the admin TOTP switch and defaults it to enabled", () => {
    expect(validateEnvironment(validEnvironment).ADMIN_TOTP_ENABLED).toBe(true);
    expect(
      validateEnvironment({ ...validEnvironment, ADMIN_TOTP_ENABLED: "false" }).ADMIN_TOTP_ENABLED,
    ).toBe(false);
    expect(() => validateEnvironment({ ...validEnvironment, ADMIN_TOTP_ENABLED: "no" })).toThrow(
      "ADMIN_TOTP_ENABLED",
    );
  });

  it("allows disabling admin TOTP outside production but never in production", () => {
    expect(isAdminTotpRequired({ NODE_ENV: "development", ADMIN_TOTP_ENABLED: "false" })).toBe(
      false,
    );
    expect(isAdminTotpRequired({ NODE_ENV: "test", ADMIN_TOTP_ENABLED: "false" })).toBe(false);
    expect(isAdminTotpRequired({ NODE_ENV: "development", ADMIN_TOTP_ENABLED: "true" })).toBe(true);
    expect(isAdminTotpRequired({ NODE_ENV: "production", ADMIN_TOTP_ENABLED: "false" })).toBe(true);
  });
});
