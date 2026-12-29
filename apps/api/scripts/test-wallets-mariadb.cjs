/* eslint-disable @typescript-eslint/no-require-imports */

const path = require("node:path");
const dotenv = require("dotenv");
const mysql = require("mysql2/promise");
const { spawnSync } = require("node:child_process");

dotenv.config({ path: path.resolve(__dirname, "../.env") });
const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
if (
  !["127.0.0.1", "localhost", "::1"].includes(databaseUrl.hostname) ||
  databaseUrl.port !== "3307" ||
  databaseUrl.pathname !== "/learn2trades_test"
) {
  throw new Error(
    "Wallet integration tests require the local learn2trades_test database on port 3307",
  );
}

async function main() {
  const databaseName = `learn2trades_wallet_test_${process.pid}`;
  const admin = await mysql.createConnection(databaseUrl.toString());
  const targetUrl = new URL(databaseUrl);
  targetUrl.pathname = `/${databaseName}`;
  let created = false;
  try {
    const [serverRows] = await admin.query("SELECT VERSION() AS version, @@port AS port");
    if (!String(serverRows[0].version).startsWith("12.3.") || Number(serverRows[0].port) !== 3307) {
      throw new Error("Wallet integration tests require MariaDB 12.3 on local port 3307");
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
      throw new Error(`Wallet test database migration failed (exit ${migration.status})`);
    }

    const target = await mysql.createConnection(targetUrl.toString());
    const packageData = [
      ["walletpart6starter", 1, "Starter", 59900, 9900],
      ["walletpart6intern", 2, "Intern", 119900, 0],
      ["walletpart6explorer", 3, "Explorer", 249900, 0],
      ["walletpart6mastery", 4, "Mastery", 599900, 0],
    ];
    for (const [id, level, name, pricePaise, refundFeePaise] of packageData) {
      await target.execute(
        "INSERT INTO packages (id, level, name, price_paise, refund_fee_paise, gst_rate, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 18, NOW(3), NOW(3))",
        [id, level, name, pricePaise, refundFeePaise],
      );
    }
    await target.end();

    const testResult = spawnSync(
      process.execPath,
      [
        path.resolve(__dirname, "../../../node_modules/jest/bin/jest.js"),
        "--config",
        path.resolve(__dirname, "../../../jest.config.cjs"),
        "--runInBand",
        "--runTestsByPath",
        path.resolve(__dirname, "../src/services/wallets.spec.ts"),
        path.resolve(__dirname, "../src/services/wallets.integration.spec.ts"),
      ],
      {
        cwd: apiDirectory,
        env: {
          ...process.env,
          DATABASE_URL: targetUrl.toString(),
          RUN_MARIADB_WALLETS: "1",
          WALLET_TEST_DATABASE: databaseName,
        },
        stdio: "inherit",
      },
    );
    if (testResult.status !== 0) {
      process.exitCode = testResult.status ?? 1;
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
