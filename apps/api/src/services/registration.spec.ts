import { generateRegistrationReferralCode, generateRegistrationUserId } from "./registration";

describe("registration identifiers", () => {
  it("generates valid unique-format user IDs outside the reserved root ID", () => {
    for (let index = 0; index < 100; index += 1) {
      const userId = generateRegistrationUserId();
      expect(userId).toMatch(/^LT\d{7}$/);
      expect(userId).not.toBe("LT0000001");
    }
  });

  it("generates seven-character referral codes containing at least one digit", () => {
    for (let index = 0; index < 100; index += 1) {
      expect(generateRegistrationReferralCode()).toMatch(/^(?=.*\d)[a-z0-9]{7}$/);
    }
  });
});
