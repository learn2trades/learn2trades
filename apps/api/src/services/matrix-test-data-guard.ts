export function assertSafeMatrixTestDatabase(
  databaseUrl: string | undefined,
  nodeEnv: string | undefined,
) {
  if (nodeEnv === "production") {
    throw new Error("Matrix test data is disabled in production");
  }
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  let databaseName: string;
  try {
    databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  } catch {
    throw new Error("DATABASE_URL must be a valid MariaDB URL");
  }
  if (databaseName !== "learn2trades_test" && !databaseName.endsWith("_test")) {
    throw new Error("Matrix test data requires learn2trades_test or a database ending in _test");
  }
  return databaseName;
}
