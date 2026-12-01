/**
 * Environment-driven configuration. Everything is read once at startup.
 */

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function bool(name: string, fallback: boolean): boolean {
  const value = env(name);
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function int(name: string, fallback: number): number {
  const value = env(name);
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) throw new Error(`${name} must be an integer, got "${value}"`);
  return parsed;
}

function list(name: string): string[] {
  return (env(name) ?? "")
    .split(",")
    .map(item => item.trim())
    .filter(Boolean);
}

function normaliseTeamDomain(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

export const config = {
  // ---- StreamOne Ion upstream ----
  ionBaseUrl: (env("ION_BASE_URL") ?? "https://ion.tdsynnex.com").replace(/\/+$/, ""),
  /** Initial refresh token from the Ion portal. Rotated tokens are persisted to ionTokenStore. */
  ionRefreshToken: env("ION_REFRESH_TOKEN"),
  /** Default reseller account ID, used when a tool call doesn't pass account_id. */
  ionAccountId: env("ION_ACCOUNT_ID"),
  ionTokenStore: env("ION_TOKEN_STORE") ?? "./data/ion-tokens.json",
  /** Refresh proactively when the refresh token is older than this, so it never hits the 32-day expiry. 0 disables. */
  ionTokenKeepaliveHours: int("ION_TOKEN_KEEPALIVE_HOURS", 24),
  ionRequestTimeoutMs: int("ION_REQUEST_TIMEOUT_MS", 60_000),

  // ---- MCP server ----
  transport: (env("TRANSPORT") ?? "http").toLowerCase() as "http" | "stdio",
  host: env("HOST") ?? "0.0.0.0",
  port: int("PORT", 3000),
  mcpPath: env("MCP_PATH") ?? "/mcp",
  /** Hostnames accepted in the Host header (DNS-rebinding protection). Empty = accept any. */
  allowedHosts: list("ALLOWED_HOSTS"),
  /** Hide every tool that creates, changes or deletes data. On by default: set READ_ONLY=false to enable writes. */
  readOnly: bool("READ_ONLY", true),
  characterLimit: int("CHARACTER_LIMIT", 25_000),

  // ---- Inbound auth ----
  /** One or more static bearer tokens (comma-separated). */
  bearerTokens: list("MCP_BEARER_TOKENS").concat(list("MCP_BEARER_TOKEN")),
  /** Cloudflare Zero Trust team domain, e.g. "acme.cloudflareaccess.com". */
  cfAccessTeamDomain: normaliseTeamDomain(env("CF_ACCESS_TEAM_DOMAIN")),
  /** Application Audience (AUD) tag(s) of the Access application, comma-separated. */
  cfAccessAud: list("CF_ACCESS_AUD"),
  /** Explicitly allow running HTTP with no inbound auth (e.g. trusted private network only). */
  allowUnauthenticated: bool("ALLOW_UNAUTHENTICATED", false),
  logLevel: (env("LOG_LEVEL") ?? "info").toLowerCase()
};

export type Config = typeof config;
