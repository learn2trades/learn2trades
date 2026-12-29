import { assertSafeMatrixTestDatabase } from "./matrix-test-data-guard.js";

describe("matrix test-data safety", () => {
  it("only allows explicitly test-named databases outside production", () => {
    expect(assertSafeMatrixTestDatabase("mysql://localhost:3307/learn2trades_test", "test")).toBe(
      "learn2trades_test",
    );
    expect(assertSafeMatrixTestDatabase("mysql://localhost:3307/sandbox_test", "development")).toBe(
      "sandbox_test",
    );
    expect(() =>
      assertSafeMatrixTestDatabase("mysql://localhost:3307/learn2trades", "development"),
    ).toThrow(/requires learn2trades_test/);
    expect(() =>
      assertSafeMatrixTestDatabase("mysql://localhost:3307/learn2trades_test", "production"),
    ).toThrow(/disabled in production/);
  });
});
