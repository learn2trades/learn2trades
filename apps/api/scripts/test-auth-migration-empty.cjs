/* eslint-disable @typescript-eslint/no-require-imports */

const path = require("node:path");
const { spawnSync } = require("node:child_process");
const mysql = require("mysql2/promise");
const dotenv = require("dotenv");

dotenv.config({ path: path.resolve(__dirname, "../.env") });

async function main() {
  const sourceUrl = new URL(process.env.DATABASE_URL ?? "");
  if (
    !["127.0.0.1", "localhost", "::1"].includes(sourceUrl.hostname) ||
    sourceUrl.port !== "3307" ||
    sourceUrl.pathname !== "/learn2trades_test"
  ) {
    throw new Error("Refusing migration test outside the local learn2trades_test database");
  }

  const databaseName = "learn2trades_auth_empty";
  const admin = await mysql.createConnection(sourceUrl.toString());
  await admin.execute(`DROP DATABASE IF EXISTS \`${databaseName}\``);
  await admin.execute(
    `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );

  const targetUrl = new URL(sourceUrl);
  targetUrl.pathname = `/${databaseName}`;
  try {
    const apiDir = path.resolve(__dirname, "..");
    const prismaCli = path.resolve(apiDir, "../../node_modules/prisma/build/index.js");
    const result = spawnSync(
      process.execPath,
      [prismaCli, "migrate", "deploy", "--schema", "prisma/schema.prisma"],
      {
        cwd: apiDir,
        env: { ...process.env, DATABASE_URL: targetUrl.toString() },
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    if (result.status !== 0) {
      throw new Error(`Migration deploy failed:\n${result.stdout}\n${result.stderr}`);
    }

    const target = await mysql.createConnection(targetUrl.toString());
    const [tables] = await target.execute(
      "SELECT COUNT(*) AS tableCount FROM information_schema.tables WHERE table_schema = ?",
      [databaseName],
    );
    const [columns] = await target.execute(
      "SELECT COUNT(*) AS columnCount FROM information_schema.columns WHERE table_schema = ? AND table_name = 'admins' AND column_name = 'totp_last_counter'",
      [databaseName],
    );
    await target.end();

    console.log(
      JSON.stringify({
        database: databaseName,
        tableCount: tables[0].tableCount,
        totpReplayColumnCount: columns[0].columnCount,
      }),
    );
  } finally {
    await admin.execute(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
