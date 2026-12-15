/**
 * Jest runs the TypeScript sources directly as native ES modules (the package is
 * "type": "module"), so `npm test` starts Node with --experimental-vm-modules.
 */
/** @type {import("jest").Config} */
export default {
  preset: "ts-jest/presets/default-esm",
  testEnvironment: "node",
  roots: ["<rootDir>/tests"],
  testMatch: ["**/?(*.)+(spec|test).ts"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { useESM: true, tsconfig: "<rootDir>/tsconfig.test.json" }]
  },
  moduleNameMapper: {
    // Sources import siblings as "./x.js" (Node16 resolution); map them to the .ts files.
    "^(\\.{1,2}/.*)\\.js$": "$1"
  },
  // Gives every test file a baseline environment (and a temp token store) before src/config.ts loads.
  setupFiles: ["<rootDir>/tests/setup-env.ts"],
  collectCoverageFrom: ["src/**/*.ts", "!src/index.ts"],
  coverageThreshold: {
    global: { statements: 90, branches: 90, functions: 90, lines: 90 }
  },
  coverageReporters: ["text", "lcov", "html"]
};
