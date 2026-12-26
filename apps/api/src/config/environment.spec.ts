import { validateEnvironment } from "./environment";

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

  it("rejects invalid registration e-mail-domain configuration", () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        REGISTRATION_ALLOWED_EMAIL_DOMAINS: "gmail.com,invalid domain",
      }),
    ).toThrow("REGISTRATION_ALLOWED_EMAIL_DOMAINS");
  });
});
