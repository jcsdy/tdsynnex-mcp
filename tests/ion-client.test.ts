// ionRequest(): URL building, auth header, 401 retry, response parsing and error mapping.
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { config } from "../src/config.js";
import { IonApiError, ionRequest, resolveAccountId, seg } from "../src/ion/client.js";
import { tokenStore } from "../src/ion/tokenStore.js";
import { installFakeIon, json, text, type FakeIon } from "./helpers/fake-ion.js";

let ion: FakeIon;

beforeEach(() => {
  ion = installFakeIon();
  tokenStore.invalidateAccessToken();
});

afterEach(() => ion.restore());

describe("ionRequest", () => {
  it("sends a bearer token and skips empty query values", async () => {
    await ionRequest({
      path: "/api/v3/accounts/555/customers",
      query: { pageSize: 50, pageToken: undefined, a: null, b: "", flag: false, "filter.name": "A & B" }
    });
    const call = ion.lastApiCall();
    expect(call.method).toBe("GET");
    expect(call.url.origin).toBe("https://ion.test");
    expect(call.path).toBe("/api/v3/accounts/555/customers");
    expect(call.query).toEqual({ pageSize: "50", flag: "false", "filter.name": "A & B" });
    expect(call.headers.get("authorization")).toMatch(/^Bearer access-\d+$/);
    expect(call.headers.get("content-type")).toBeNull();
    expect(call.body).toBe("");
  });

  it("JSON-encodes a body and sets Content-Type", async () => {
    await ionRequest({ method: "POST", path: "/x", body: { a: 1 } });
    const call = ion.lastApiCall();
    expect(call.method).toBe("POST");
    expect(call.headers.get("content-type")).toBe("application/json");
    expect(call.json).toEqual({ a: 1 });
  });

  it("parses JSON, returns text for CSV and null for empty bodies", async () => {
    ion.setHandler(() => json({ items: [1, 2] }));
    await expect(ionRequest({ path: "/json" })).resolves.toEqual({ items: [1, 2] });

    ion.setHandler(() => text("a,b\n1,2", 200, "text/csv"));
    await expect(ionRequest({ path: "/csv" })).resolves.toBe("a,b\n1,2");

    ion.setHandler(() => new Response(null, { status: 204 }));
    await expect(ionRequest({ path: "/empty" })).resolves.toBeNull();
  });

  it("parses JSON-looking bodies even without a JSON content type", async () => {
    ion.setHandler(() => text('  [{"id":1}]'));
    await expect(ionRequest({ path: "/x" })).resolves.toEqual([{ id: 1 }]);
    ion.setHandler(() => text("{broken", 200, "application/json"));
    await expect(ionRequest({ path: "/x" })).resolves.toBe("{broken");
  });

  it("refreshes the token and retries once on 401", async () => {
    let first = true;
    ion.setHandler(() => {
      if (first) {
        first = false;
        return json({ message: "expired" }, 401);
      }
      return json({ ok: true });
    });
    await expect(ionRequest({ path: "/x" })).resolves.toEqual({ ok: true });
    const [a, b] = ion.apiCalls();
    expect(a.headers.get("authorization")).not.toBe(b.headers.get("authorization"));
  });

  it("gives up after a second 401", async () => {
    ion.setHandler(() => json({ message: "nope" }, 401));
    await expect(ionRequest({ path: "/x" })).rejects.toThrow(/rejected the access token \(HTTP 401\).*Upstream said: nope/);
    expect(ion.apiCalls()).toHaveLength(2);
  });

  it.each([
    [400, "rejected the request as invalid (HTTP 400)"],
    [403, "Permission denied (HTTP 403)"],
    [404, "Not found (HTTP 404)"],
    [409, "Conflict (HTTP 409)"],
    [429, "Rate limited by StreamOne Ion (HTTP 429)"],
    [500, "server error (HTTP 500)"],
    [503, "server error (HTTP 503)"],
    [418, "StreamOne Ion returned HTTP 418."]
  ])("maps HTTP %i to an actionable error", async (status, message) => {
    ion.setHandler(() => json({ message: "detail here" }, status));
    const error = (await ionRequest({ path: "/x" }).catch(e => e)) as IonApiError;
    expect(error).toBeInstanceOf(IonApiError);
    expect(error.status).toBe(status);
    expect(error.detail).toBe("detail here");
    expect(error.message).toContain(message);
    expect(error.message).toContain("Upstream said: detail here");
  });

  it.each([
    [{ error_description: "bad field" }, "bad field"],
    [{ error: "invalid" }, "invalid"],
    [{ detail: "why" }, "why"],
    [{ errors: [{ field: "x" }] }, '[{"field":"x"}]'],
    [{ other: 1 }, '{"other":1}']
  ])("extracts the error detail from %j", async (body, detail) => {
    ion.setHandler(() => json(body, 400));
    await expect(ionRequest({ path: "/x" })).rejects.toMatchObject({ detail });
  });

  it("collapses whitespace in non-JSON error bodies and caps their length", async () => {
    ion.setHandler(() => text(`<html>\n  <body>Gateway   error</body>\n</html>${"x".repeat(1000)}`, 502));
    const error = (await ionRequest({ path: "/x" }).catch(e => e)) as IonApiError;
    expect(error.detail.startsWith("<html> <body>Gateway error</body> </html>")).toBe(true);
    expect(error.detail.length).toBe(500);
  });

  it("omits the upstream suffix when the error body is empty", async () => {
    ion.setHandler(() => new Response("", { status: 404 }));
    const error = (await ionRequest({ path: "/x" }).catch(e => e)) as IonApiError;
    expect(error.message).not.toContain("Upstream said");
  });

  it("turns a timeout into a helpful message", async () => {
    const original = config.ionRequestTimeoutMs;
    config.ionRequestTimeoutMs = 20;
    // Never answers; only the timeout signal ends the request.
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("/oauth/")) return json({ access_token: "t", expires_in: 7200 });
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }) as typeof fetch;
    try {
      await expect(ionRequest({ path: "/slow" })).rejects.toThrow(/did not respond within 0s/);
    } finally {
      config.ionRequestTimeoutMs = original;
    }
  });

  it("passes caller aborts through unchanged", async () => {
    const controller = new AbortController();
    controller.abort(new Error("client went away"));
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("/oauth/")) return json({ access_token: "t", expires_in: 7200 });
      init?.signal?.throwIfAborted();
      return json({});
    }) as typeof fetch;
    await expect(ionRequest({ path: "/x", signal: controller.signal })).rejects.toThrow("client went away");
  });
});

describe("resolveAccountId", () => {
  it("prefers the argument, falls back to ION_ACCOUNT_ID and URL-encodes", () => {
    expect(resolveAccountId(123)).toBe("123");
    expect(resolveAccountId(undefined)).toBe("555");
    expect(resolveAccountId("a/b")).toBe("a%2Fb");
  });

  it("explains what to do when no account is available", () => {
    const original = config.ionAccountId;
    config.ionAccountId = undefined;
    try {
      expect(() => resolveAccountId(undefined)).toThrow(/Pass account_id .* or set ION_ACCOUNT_ID/);
      expect(() => resolveAccountId("")).toThrow(/ION_ACCOUNT_ID is not set/);
    } finally {
      config.ionAccountId = original;
    }
  });
});

describe("seg", () => {
  it("encodes path segments so IDs can't escape their position", () => {
    expect(seg(42)).toBe("42");
    expect(seg("../../admin")).toBe("..%2F..%2Fadmin");
    expect(seg("a b?c#d")).toBe("a%20b%3Fc%23d");
  });
});
