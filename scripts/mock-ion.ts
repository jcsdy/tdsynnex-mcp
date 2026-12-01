/**
 * Minimal mock of the StreamOne Ion API for local testing (used by scripts/smoke.ts).
 * Enforces single-use refresh tokens like the real service.
 */
import { createServer } from "node:http";

let validRefresh = new Set(["seed-refresh-token"]);
let validAccess = new Set<string>();
let counter = 0;
export const stats = { refreshes: 0, rejected401: 0 };

export function startMockIon(port: number) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    const send = (status: number, body: unknown, type = "application/json") => {
      res.writeHead(status, { "content-type": type });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };

    if (url.pathname === "/oauth/token") {
      const form = new URLSearchParams(raw);
      const rt = form.get("refresh_token") ?? "";
      if (form.get("grant_type") !== "refresh_token" || !validRefresh.has(rt)) {
        return send(400, { error: "invalid_grant" });
      }
      validRefresh.delete(rt); // single use
      counter++;
      stats.refreshes++;
      const access = `access-${counter}`;
      const refresh = `refresh-${counter}`;
      validRefresh = new Set([refresh]);
      validAccess = new Set([access]);
      return send(200, { access_token: access, refresh_token: refresh, expires_in: 7200, token_type: "Bearer" });
    }
    if (url.pathname === "/oauth/validateAccess") {
      const token = new URLSearchParams(raw).get("access_token") ?? "";
      return send(200, { valid: validAccess.has(token) });
    }

    const auth = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (!validAccess.has(auth)) {
      stats.rejected401++;
      return send(401, { message: "invalid token" });
    }

    let m: RegExpMatchArray | null;
    if ((m = url.pathname.match(/^\/api\/v3\/accounts\/(\d+)\/customers$/)) && req.method === "GET") {
      const size = Number(url.searchParams.get("pageSize"));
      const customers = Array.from({ length: size }, (_, i) => ({
        id: String(1000 + i),
        customerOrganization: `Customer ${i}`,
        customerEmail: `c${i}@example.com`,
        notes: "x".repeat(400)
      }));
      return send(200, { customers, nextPageToken: "page2" });
    }
    if ((m = url.pathname.match(/^\/api\/v3\/accounts\/(\d+)\/customers\/(\d+)$/)) && req.method === "GET") {
      if (m[2] === "404") return send(404, { message: "customer not found" });
      return send(200, { id: m[2], accountId: m[1], customerOrganization: "Contoso" });
    }
    if (url.pathname.match(/^\/api\/v3\/accounts\/\d+\/subscriptions$/)) {
      return send(200, {
        totalCount: "3",
        items: [{ id: "s1", query: Object.fromEntries(url.searchParams) }, { id: "s2" }],
        paginationResponse: { totalSize: 3 }
      });
    }
    if (url.pathname.match(/^\/api\/v3\/accounts\/\d+\/reports\/\d+\/reportDataCsv$/)) {
      const rows = Array.from({ length: 50 }, (_, i) => `${i},Customer ${i},${(i * 1.5).toFixed(2)}`);
      return send(200, ["id,customer,amount", ...rows].join("\n"), "text/csv");
    }
    if (url.pathname.match(/^\/api\/v3\/accounts\/\d+\/customers\/\d+\/orders$/) && req.method === "POST") {
      return send(200, { id: "order-1", received: JSON.parse(raw) });
    }
    send(404, { message: `no mock for ${req.method} ${url.pathname}` });
  });
  return new Promise<typeof server>(resolve => server.listen(port, "127.0.0.1", () => resolve(server)));
}

/** Simulate Ion revoking the current access token (forces a 401 + refresh). */
export function revokeAccessTokens() {
  validAccess = new Set();
}
