import { csvEscape, formulaSafeCsv } from "./admin-reports.js";

describe("admin report CSV protection", () => {
  it("prefixes formula-leading text", () => {
    expect(formulaSafeCsv("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(formulaSafeCsv("+123")).toBe("'+123");
    expect(formulaSafeCsv("-123")).toBe("'-123");
    expect(formulaSafeCsv("@SUM")).toBe("'@SUM");
  });

  it("escapes quoted CSV values", () => {
    expect(csvEscape('A "quoted" name')).toBe('"A ""quoted"" name"');
  });
});
