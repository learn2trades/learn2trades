import {
  detectCompanyQrImageType,
  percentagePaise,
  submitQrTopUp,
  validateTransferOrWithdrawalAmount,
  WalletError,
  type UploadedCompanyQr,
} from "./wallets.js";

describe("company payment QR validation", () => {
  it("rounds percentage fees in paise", () => {
    expect(percentagePaise(25_000, 10)).toBe(2_500);
    expect(percentagePaise(50_001, 5)).toBe(2_500);
  });

  it.each([
    [49_900, 400],
    [50_000, undefined],
    [75_000, 400],
    [100_000, undefined],
  ])("validates wallet amount %d", (amount, status) => {
    if (status) {
      expect(() => validateTransferOrWithdrawalAmount(amount)).toThrow(WalletError);
    } else {
      expect(() => validateTransferOrWithdrawalAmount(amount)).not.toThrow();
    }
  });
  it.each([
    ["company.png", "image/png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), "image/png"],
    ["company.jpg", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff]), "image/jpeg"],
    ["company.webp", "image/webp", Buffer.from("RIFF0000WEBP", "ascii"), "image/webp"],
  ])("recognizes %s using its file signature", (name, mimetype, signature, contentType) => {
    const file = {
      path: "",
      originalname: name,
      mimetype,
      size: signature.length,
    } satisfies UploadedCompanyQr;
    expect(detectCompanyQrImageType(file, signature).contentType).toBe(contentType);
  });

  it("rejects a fake image whose declared type does not match its signature", () => {
    expect(() =>
      detectCompanyQrImageType(
        {
          path: "",
          originalname: "company.png",
          mimetype: "image/png",
          size: 12,
        },
        Buffer.from("not-an-image"),
      ),
    ).toThrow(new WalletError(400, "Company QR must be a valid PNG, JPEG, or WebP image"));
  });

  it("requires a 12 to 22 character alphanumeric payment reference", async () => {
    await expect(
      submitQrTopUp({
        userId: "test-user",
        amountPaise: 100,
        utr: "12345678901",
        screenshot: { path: "", originalname: "proof.png", mimetype: "image/png", size: 1 },
      }),
    ).rejects.toMatchObject({ status: 400, message: "Payment reference must contain 12 to 22 letters or digits" });
  });
});
