// Inbound auth middleware: static bearer tokens and Cloudflare Access JWTs.
// src/auth.ts reads config at import time, so each case sets the env and re-imports it.
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextFunction, Request, Response } from "express";

const jwtVerify = jest.fn<(...args: unknown[]) => Promise<{ payload: Record<string, unknown> }>>();
const createRemoteJWKSet = jest.fn((url: URL) => ({ jwksUrl: url.href }));
jest.unstable_mockModule("jose", () => ({ jwtVerify, createRemoteJWKSet }));

const AUTH_ENV = ["MCP_BEARER_TOKEN", "MCP_BEARER_TOKENS", "CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD"];

async function loadAuth(env: Record<string, string>) {
  for (const key of AUTH_ENV) delete process.env[key];
  Object.assign(process.env, env);
  jest.resetModules();
  return import("../src/auth.js");
}

function mockRes() {
  const res = {
    locals: {} as Record<string, unknown>,
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    setHeader(name: string, value: string) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    }
  };
  return res;
}

async function run(middleware: (req: Request, res: Response, next: NextFunction) => Promise<void>, headers: Record<string, string>) {
  const req = { headers, ip: "203.0.113.9", path: "/mcp" } as unknown as Request;
  const res = mockRes();
  const next = jest.fn();
  await middleware(req, res as unknown as Response, next as unknown as NextFunction);
  return { res, next, passed: next.mock.calls.length === 1 };
}

let stderr: jest.SpiedFunction<typeof process.stderr.write>;
beforeEach(() => {
  jwtVerify.mockReset();
  createRemoteJWKSet.mockClear();
  stderr = jest.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  stderr.mockRestore();
  for (const key of AUTH_ENV) delete process.env[key];
});

describe("no auth configured", () => {
  it("reports auth as disabled and lets requests through as 'none'", async () => {
    const auth = await loadAuth({});
    expect(auth.authEnabled).toBe(false);
    expect(auth.authMethods).toEqual({ bearer: false, cloudflareAccess: false });
    const { res, passed } = await run(auth.requireAuth(), {});
    expect(passed).toBe(true);
    expect(res.locals.auth).toEqual({ method: "none" });
    expect(createRemoteJWKSet).not.toHaveBeenCalled();
  });
});

describe("bearer tokens", () => {
  it("accepts any configured token, case-insensitive scheme, extra whitespace", async () => {
    const auth = await loadAuth({ MCP_BEARER_TOKENS: "token-one,token-two" });
    expect(auth.authMethods).toEqual({ bearer: true, cloudflareAccess: false });
    for (const header of ["Bearer token-one", "bearer token-two", "BEARER   token-one  "]) {
      const { res, passed } = await run(auth.requireAuth(), { authorization: header });
      expect(passed).toBe(true);
      expect(res.locals.auth).toEqual({ method: "bearer", subject: "bearer-token" });
    }
  });

  it.each([
    ["a wrong token", { authorization: "Bearer token-three" }],
    ["a prefix of a valid token", { authorization: "Bearer token-on" }],
    ["another scheme", { authorization: "Basic token-one" }],
    ["no header", {}]
  ])("rejects %s with a JSON-RPC 401 and a Bearer challenge", async (_name, headers) => {
    const auth = await loadAuth({ MCP_BEARER_TOKEN: "token-one" });
    const { res, passed } = await run(auth.requireAuth(), headers as Record<string, string>);
    expect(passed).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toBe('Bearer realm="tdsynnex-mcp"');
    expect(res.body).toEqual({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
  });
});

describe("Cloudflare Access", () => {
  const CF_ENV = { CF_ACCESS_TEAM_DOMAIN: "https://acme.cloudflareaccess.com/", CF_ACCESS_AUD: "aud-1,aud-2" };

  it("needs both the team domain and an AUD tag", async () => {
    expect((await loadAuth({ CF_ACCESS_TEAM_DOMAIN: "acme.cloudflareaccess.com" })).authMethods.cloudflareAccess).toBe(false);
    expect((await loadAuth({ CF_ACCESS_AUD: "aud-1" })).authMethods.cloudflareAccess).toBe(false);
  });

  it("verifies the header JWT against the team's JWKS, issuer and audiences", async () => {
    const auth = await loadAuth(CF_ENV);
    expect(auth.authMethods).toEqual({ bearer: false, cloudflareAccess: true });
    expect(createRemoteJWKSet).toHaveBeenCalledWith(new URL("https://acme.cloudflareaccess.com/cdn-cgi/access/certs"));

    jwtVerify.mockResolvedValue({ payload: { email: "jo@example.com", sub: "123" } });
    const { res, passed } = await run(auth.requireAuth(), { "cf-access-jwt-assertion": "header.jwt" });
    expect(passed).toBe(true);
    expect(res.locals.auth).toEqual({ method: "cloudflare-access", subject: "jo@example.com" });
    expect(jwtVerify).toHaveBeenCalledWith(
      "header.jwt",
      { jwksUrl: "https://acme.cloudflareaccess.com/cdn-cgi/access/certs" },
      { issuer: "https://acme.cloudflareaccess.com", audience: ["aud-1", "aud-2"] }
    );
  });

  it("falls back to the CF_Authorization cookie", async () => {
    const auth = await loadAuth(CF_ENV);
    jwtVerify.mockResolvedValue({ payload: { common_name: "service-token-id" } });
    const { res, passed } = await run(auth.requireAuth(), { cookie: "theme=dark; CF_Authorization=cookie.jwt; other=1" });
    expect(passed).toBe(true);
    expect(jwtVerify.mock.calls[0][0]).toBe("cookie.jwt");
    expect(res.locals.auth).toEqual({ method: "cloudflare-access", subject: "service-token-id" });
  });

  it("uses sub when there's no email or common_name", async () => {
    const auth = await loadAuth(CF_ENV);
    jwtVerify.mockResolvedValue({ payload: { sub: "user-sub" } });
    const { res } = await run(auth.requireAuth(), { "cf-access-jwt-assertion": "jwt" });
    expect(res.locals.auth).toEqual({ method: "cloudflare-access", subject: "user-sub" });
  });

  it("rejects an invalid JWT without a Bearer challenge when only Access is configured", async () => {
    const auth = await loadAuth(CF_ENV);
    jwtVerify.mockRejectedValue(new Error("signature verification failed"));
    const { res, passed } = await run(auth.requireAuth(), { "cf-access-jwt-assertion": "forged" });
    expect(passed).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });

  it("rejects requests that bypass Cloudflare (no JWT) without calling jose", async () => {
    const auth = await loadAuth(CF_ENV);
    const { passed } = await run(auth.requireAuth(), {});
    expect(passed).toBe(false);
    expect(jwtVerify).not.toHaveBeenCalled();
  });
});

describe("both methods", () => {
  const BOTH = { CF_ACCESS_TEAM_DOMAIN: "acme.cloudflareaccess.com", CF_ACCESS_AUD: "aud-1", MCP_BEARER_TOKEN: "svc-token" };

  it("accepts a bearer token when the Access JWT is missing or invalid", async () => {
    const auth = await loadAuth(BOTH);
    jwtVerify.mockRejectedValue(new Error("expired"));
    const { res, passed } = await run(auth.requireAuth(), {
      "cf-access-jwt-assertion": "expired.jwt",
      authorization: "Bearer svc-token"
    });
    expect(passed).toBe(true);
    expect(res.locals.auth).toMatchObject({ method: "bearer" });
  });

  it("prefers the Access identity when both are valid", async () => {
    const auth = await loadAuth(BOTH);
    jwtVerify.mockResolvedValue({ payload: { email: "jo@example.com" } });
    const { res } = await run(auth.requireAuth(), {
      "cf-access-jwt-assertion": "jwt",
      authorization: "Bearer svc-token"
    });
    expect(res.locals.auth).toEqual({ method: "cloudflare-access", subject: "jo@example.com" });
  });
});
