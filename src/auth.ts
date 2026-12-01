/**
 * Inbound authentication for the HTTP transport.
 *
 * Two independent methods; a request is accepted if ANY configured method accepts it:
 *
 *  1. Cloudflare Access: verifies the `Cf-Access-Jwt-Assertion` header (or CF_Authorization
 *     cookie) that Cloudflare adds after the user passes the Access policy (SSO). Verification
 *     against the team's JWKS means requests that bypass Cloudflare are rejected.
 *  2. Static bearer token(s): `Authorization: Bearer <MCP_BEARER_TOKEN>`, for deployments
 *     without Cloudflare Access (or for scripts/service clients).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { config } from "./config.js";
import { log } from "./log.js";

export interface AuthResult {
  method: "cloudflare-access" | "bearer" | "none";
  subject?: string;
}

const digest = (value: string) => createHash("sha256").update(value).digest();
const bearerDigests = config.bearerTokens.map(digest);

function checkBearer(req: Request): AuthResult | undefined {
  if (bearerDigests.length === 0) return undefined;
  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return undefined;
  const presented = digest(match[1].trim());
  // Compare fixed-length digests in constant time
  const ok = bearerDigests.some(expected => timingSafeEqual(expected, presented));
  return ok ? { method: "bearer", subject: "bearer-token" } : undefined;
}

const cfEnabled = Boolean(config.cfAccessTeamDomain && config.cfAccessAud.length > 0);
const cfIssuer = cfEnabled ? `https://${config.cfAccessTeamDomain}` : "";
const cfJwks = cfEnabled ? createRemoteJWKSet(new URL(`${cfIssuer}/cdn-cgi/access/certs`)) : undefined;

function cfToken(req: Request): string | undefined {
  const header = req.headers["cf-access-jwt-assertion"];
  if (typeof header === "string" && header) return header;
  const cookie = req.headers.cookie ?? "";
  const match = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(cookie);
  return match?.[1];
}

async function checkCloudflare(req: Request): Promise<AuthResult | undefined> {
  if (!cfJwks) return undefined;
  const token = cfToken(req);
  if (!token) return undefined;
  try {
    const { payload } = await jwtVerify(token, cfJwks, { issuer: cfIssuer, audience: config.cfAccessAud });
    const claims = payload as JWTPayload & { email?: string; common_name?: string };
    return { method: "cloudflare-access", subject: claims.email ?? claims.common_name ?? claims.sub };
  } catch (error) {
    log.warn("Rejected Cloudflare Access JWT", { error: String(error) });
    return undefined;
  }
}

export const authMethods = {
  bearer: bearerDigests.length > 0,
  cloudflareAccess: cfEnabled
};

export const authEnabled = authMethods.bearer || authMethods.cloudflareAccess;

/** Express middleware enforcing the configured auth methods. */
export function requireAuth() {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!authEnabled) {
      res.locals.auth = { method: "none" } satisfies AuthResult;
      return next();
    }
    const result = (await checkCloudflare(req)) ?? checkBearer(req);
    if (result) {
      res.locals.auth = result;
      log.debug("Authenticated request", { method: result.method, subject: result.subject });
      return next();
    }
    log.info("Rejected unauthenticated request", { ip: req.ip, path: req.path });
    if (authMethods.bearer) res.setHeader("WWW-Authenticate", 'Bearer realm="tdsynnex-mcp"');
    res.status(401).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized" },
      id: null
    });
  };
}
