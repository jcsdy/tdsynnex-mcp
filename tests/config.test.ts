// Environment parsing in src/config.ts (read once at import, so each case re-imports it).
import { afterEach, describe, expect, it, jest } from "@jest/globals";

const baseline = { ...process.env };

async function loadConfig(env: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  jest.resetModules();
  return (await import("../src/config.js")).config;
}

afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in baseline)) delete process.env[key];
  Object.assign(process.env, baseline);
});

describe("config", () => {
  it("applies safe defaults when nothing is set", async () => {
    const config = await loadConfig({
      ION_BASE_URL: undefined,
      ION_REFRESH_TOKEN: undefined,
      ION_ACCOUNT_ID: undefined,
      ION_TOKEN_STORE: undefined,
      ION_TOKEN_KEEPALIVE_HOURS: undefined,
      READ_ONLY: undefined,
      LOG_LEVEL: undefined
    });
    expect(config).toMatchObject({
      ionBaseUrl: "https://ion.tdsynnex.com",
      ionRefreshToken: undefined,
      ionAccountId: undefined,
      ionTokenStore: "./data/ion-tokens.json",
      ionTokenKeepaliveHours: 24,
      ionRequestTimeoutMs: 60_000,
      transport: "http",
      host: "0.0.0.0",
      port: 8080,
      mcpPath: "/mcp",
      allowedHosts: [],
      readOnly: true,
      characterLimit: 25_000,
      bearerTokens: [],
      cfAccessTeamDomain: undefined,
      cfAccessAud: [],
      allowUnauthenticated: false,
      logLevel: "info"
    });
  });

  it("is read-only unless READ_ONLY is explicitly falsy", async () => {
    expect((await loadConfig({ READ_ONLY: "false" })).readOnly).toBe(false);
    expect((await loadConfig({ READ_ONLY: "0" })).readOnly).toBe(false);
    expect((await loadConfig({ READ_ONLY: "TRUE" })).readOnly).toBe(true);
    expect((await loadConfig({ READ_ONLY: "yes" })).readOnly).toBe(true);
    expect((await loadConfig({ READ_ONLY: "   " })).readOnly).toBe(true);
  });

  it("trims values and strips trailing slashes from the base URL", async () => {
    const config = await loadConfig({ ION_BASE_URL: "  https://ion.example.com///  ", ION_ACCOUNT_ID: " 42 " });
    expect(config.ionBaseUrl).toBe("https://ion.example.com");
    expect(config.ionAccountId).toBe("42");
  });

  it("parses integers and rejects non-numeric values", async () => {
    expect((await loadConfig({ PORT: "9000", CHARACTER_LIMIT: "1234" })).port).toBe(9000);
    await expect(loadConfig({ PORT: "eighty" })).rejects.toThrow('PORT must be an integer, got "eighty"');
  });

  it("merges MCP_BEARER_TOKENS and MCP_BEARER_TOKEN into one list", async () => {
    const config = await loadConfig({ MCP_BEARER_TOKENS: "a, b,,", MCP_BEARER_TOKEN: "c" });
    expect(config.bearerTokens).toEqual(["a", "b", "c"]);
  });

  it("splits comma-separated lists", async () => {
    const config = await loadConfig({ ALLOWED_HOSTS: "mcp.example.com, localhost", CF_ACCESS_AUD: "aud1,aud2" });
    expect(config.allowedHosts).toEqual(["mcp.example.com", "localhost"]);
    expect(config.cfAccessAud).toEqual(["aud1", "aud2"]);
  });

  it("normalises the Cloudflare team domain to a bare host", async () => {
    const config = await loadConfig({ CF_ACCESS_TEAM_DOMAIN: "https://acme.cloudflareaccess.com/" });
    expect(config.cfAccessTeamDomain).toBe("acme.cloudflareaccess.com");
  });

  it("lower-cases TRANSPORT and LOG_LEVEL", async () => {
    const config = await loadConfig({ TRANSPORT: "STDIO", LOG_LEVEL: "DEBUG" });
    expect(config.transport).toBe("stdio");
    expect(config.logLevel).toBe("debug");
  });
});
