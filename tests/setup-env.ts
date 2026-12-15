/**
 * Runs before each test file's modules load. src/config.ts reads the environment once at
 * import time, so this is where the baseline test configuration lives. Tests that need a
 * different configuration set process.env and re-import with jest.resetModules().
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testEnv: Record<string, string> = {
  ION_BASE_URL: "https://ion.test",
  ION_REFRESH_TOKEN: "seed-refresh-token",
  ION_ACCOUNT_ID: "555",
  ION_TOKEN_STORE: join(mkdtempSync(join(tmpdir(), "tdsynnex-mcp-test-")), "tokens.json"),
  ION_TOKEN_KEEPALIVE_HOURS: "0",
  READ_ONLY: "false",
  LOG_LEVEL: "error"
};

// Start from a clean slate so a developer's shell or .env can't leak into the tests.
for (const key of [
  "ION_REQUEST_TIMEOUT_MS",
  "TRANSPORT",
  "HOST",
  "PORT",
  "MCP_PATH",
  "ALLOWED_HOSTS",
  "CHARACTER_LIMIT",
  "MCP_BEARER_TOKEN",
  "MCP_BEARER_TOKENS",
  "CF_ACCESS_TEAM_DOMAIN",
  "CF_ACCESS_AUD",
  "ALLOW_UNAUTHENTICATED"
]) {
  delete process.env[key];
}
Object.assign(process.env, testEnv);
