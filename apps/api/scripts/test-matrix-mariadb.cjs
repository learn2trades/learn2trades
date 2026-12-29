/* eslint-disable @typescript-eslint/no-require-imports */

const path = require("node:path");
const dotenv = require("dotenv");
const mysql = require("mysql2/promise");
const { spawnSync } = require("node:child_process");

dotenv.config({ path: path.resolve(__dirname, "../.env") });
let databaseUrl;
try {
  databaseUrl = new URL(process.env.DATABASE_URL ?? "");
} catch {
  throw new Error("Matrix integration tests require a valid DATABASE_URL");
}
if (
  !["127.0.0.1", "localhost", "::1"].includes(databaseUrl.hostname) ||
  databaseUrl.port !== "3307" ||
  databaseUrl.pathname !== "/learn2trades_test"
) {
  throw new Error(
    "Matrix integration tests require the local learn2trades_test database on port 3307",
  );
}

async function main() {
  const databaseName = `learn2trades_matrix_${process.pid}_test`;
  const admin = await mysql.createConnection(databaseUrl.toString());
  const targetUrl = new URL(databaseUrl);
  targetUrl.pathname = `/${databaseName}`;
  let created = false;
  try {
    const [serverRows] = await admin.query("SELECT VERSION() AS version, @@port AS port");
    if (!String(serverRows[0].version).startsWith("12.3.") || Number(serverRows[0].port) !== 3307) {
      throw new Error("Matrix integration tests require MariaDB 12.3 on local port 3307");
    }
    await admin.query(
      `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    created = true;

    const apiDirectory = path.resolve(__dirname, "..");
    const prismaCli = path.resolve(apiDirectory, "../../node_modules/prisma/build/index.js");
    const migration = spawnSync(
      process.execPath,
      [prismaCli, "migrate", "deploy", "--schema", "prisma/schema.prisma"],
      {
        cwd: apiDirectory,
        env: { ...process.env, DATABASE_URL: targetUrl.toString() },
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    if (migration.status !== 0) {
      throw new Error(`Matrix test database migration failed (exit ${migration.status})`);
    }

    const testResult = spawnSync(
      process.execPath,
      [
        path.resolve(apiDirectory, "../../node_modules/jest/bin/jest.js"),
        "--config",
        path.resolve(apiDirectory, "../../jest.config.cjs"),
        "--runInBand",
        "--runTestsByPath",
        path.resolve(apiDirectory, "src/services/matrix.spec.ts"),
        path.resolve(apiDirectory, "src/services/matrix.integration.spec.ts"),
      ],
      {
        cwd: apiDirectory,
        env: {
          ...process.env,
          DATABASE_URL: targetUrl.toString(),
          RUN_MARIADB_MATRIX: "1",
        },
        stdio: "inherit",
      },
    );
    if (testResult.status !== 0) process.exitCode = testResult.status ?? 1;
    else {
      const sampleDataScript = path.resolve(apiDirectory, "scripts/matrix-test-data.ts");
      const tsxCli = path.resolve(apiDirectory, "../../node_modules/tsx/dist/cli.mjs");
      const runSampleData = (args) =>
        spawnSync(process.execPath, [tsxCli, sampleDataScript, ...args], {
          cwd: apiDirectory,
          env: { ...process.env, DATABASE_URL: targetUrl.toString() },
          stdio: "inherit",
        });
      const generated = runSampleData(["--count", "30"]);
      if (generated.status !== 0) {
        throw new Error(`Matrix sample data generation failed (exit ${generated.status})`);
      }
      const cleaned = runSampleData(["--cleanup"]);
      if (cleaned.status !== 0) {
        throw new Error(`Matrix sample data cleanup failed (exit ${cleaned.status})`);
      }
    }
  } finally {
    if (created) await admin.query(`DROP DATABASE \`${databaseName}\``);
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
