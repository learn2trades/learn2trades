import { FakeRegistrationMailer } from "./registration-mailer";

describe("FakeRegistrationMailer", () => {
  it("records the User ID delivery without contacting SMTP", async () => {
    const mailer = new FakeRegistrationMailer();
    await mailer.sendUserId("member@gmail.com", "LT1234567");
    expect(mailer.messages).toEqual([{ recipient: "member@gmail.com", userId: "LT1234567" }]);
    expect(mailer.mode).toBe("simulated");
  });
});
