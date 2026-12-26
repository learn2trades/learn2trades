/* eslint-disable @typescript-eslint/no-require-imports */

const path = require("node:path");
const dotenv = require("dotenv");

dotenv.config({ path: path.resolve(__dirname, "../.env") });
process.env.RUN_MARIADB_REGISTRATION = "1";
process.argv.push(
  "--config",
  path.resolve(__dirname, "../../../jest.config.cjs"),
  "--runInBand",
  "--runTestsByPath",
  path.resolve(__dirname, "../src/services/registration.integration.spec.ts"),
);
require(path.resolve(__dirname, "../../../node_modules/jest/bin/jest.js"));
