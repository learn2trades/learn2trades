import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
if (
  !["127.0.0.1", "localhost", "::1"].includes(databaseUrl.hostname) ||
  databaseUrl.port !== "3307" ||
  databaseUrl.pathname !== "/learn2trades_test"
) {
  throw new Error(
    "Library integration tests require the local learn2trades_test database on port 3307",
  );
}

const result = spawnSync(
  process.execPath,
  [
    "-r",
    "dotenv/config",
    path.resolve(__dirname, "../../../node_modules/jest/bin/jest.js"),
    "--config",
    path.resolve(__dirname, "../../../jest.config.cjs"),
    "--runInBand",
    "--runTestsByPath",
    "src/routes/library.integration.spec.ts",
  ],
  {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, RUN_MARIADB_LIBRARY: "1" },
    stdio: "inherit",
  },
);

if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
