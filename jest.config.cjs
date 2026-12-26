module.exports = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/apps/**/*.spec.ts", "<rootDir>/packages/**/*.spec.ts"],
  transform: {
    "^.+\\.[tj]s$": ["@swc/jest"],
  },
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
    "^@learn2trades/shared$": "<rootDir>/packages/shared/src/index.ts",
  },
  clearMocks: true,
};
