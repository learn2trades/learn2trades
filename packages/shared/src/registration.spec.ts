import {
  createRegistrationSchema,
  parseRegistrationEmailDomains,
  registrationSchema,
} from "./index";

const validRegistration = {
  referralCode: "ab12cd3",
  fullName: "Ada Lovelace",
  mobile: "9876543210",
  email: "ada@gmail.com",
  password: "securepass",
  confirmPassword: "securepass",
  termsConsent: true,
};

describe("registrationSchema", () => {
  it("accepts valid details and normalizes name, phone stays local digits, and e-mail", () => {
    expect(
      registrationSchema.parse({ ...validRegistration, fullName: " Ada ", email: "ADA@GMAIL.COM" }),
    ).toMatchObject({
      fullName: "Ada",
      email: "ada@gmail.com",
      mobile: "9876543210",
    });
  });

  it.each([
    ["missing referral code", { referralCode: undefined }],
    ["referral code", { referralCode: "abcdefg" }],
    ["missing full name", { fullName: undefined }],
    ["empty name", { fullName: " " }],
    ["long name", { fullName: "a".repeat(161) }],
    ["missing mobile", { mobile: undefined }],
    ["short mobile", { mobile: "12345" }],
    ["invalid mobile start", { mobile: "5876543210" }],
    ["missing e-mail", { email: undefined }],
    ["malformed e-mail", { email: "not-an-email" }],
    ["blocked domain", { email: "ada@example.com" }],
    ["missing password", { password: undefined }],
    ["short password", { password: "short", confirmPassword: "short" }],
    ["missing confirmation", { confirmPassword: undefined }],
    ["password mismatch", { confirmPassword: "different" }],
    ["omitted consent", { termsConsent: undefined }],
    ["missing consent", { termsConsent: false }],
  ])("rejects invalid %s", (_rule, override) => {
    expect(registrationSchema.safeParse({ ...validRegistration, ...override }).success).toBe(false);
  });

  it.each(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com"])(
    "accepts the configured default domain %s",
    (domain) => {
      expect(
        registrationSchema.safeParse({ ...validRegistration, email: `member@${domain}` }).success,
      ).toBe(true);
    },
  );

  it("supports a configured e-mail domain list", () => {
    expect(
      createRegistrationSchema(["example.org"]).safeParse({
        ...validRegistration,
        email: "member@example.org",
      }).success,
    ).toBe(true);
    expect(parseRegistrationEmailDomains("Example.org, example.net")).toEqual([
      "example.org",
      "example.net",
    ]);
  });
});
