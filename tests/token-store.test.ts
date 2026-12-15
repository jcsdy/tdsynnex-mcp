// IonTokenStore: seeding, persistence of rotated refresh tokens, single-flight refresh, errors.
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { config } from "../src/config.js";
import { IonTokenStore, TokenError } from "../src/ion/tokenStore.js";
import { installFakeIon, json, text, type FakeIon } from "./helpers/fake-ion.js";

const BASE = "https://ion.test";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

let dir: string;
let storePath: string;
let ion: FakeIon;
let stderr: jest.SpiedFunction<typeof process.stderr.write>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ion-store-"));
  storePath = join(dir, "nested", "tokens.json");
  ion = installFakeIon();
  stderr = jest.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  ion.restore();
  stderr.mockRestore();
  jest.useRealTimers();
});

/** The constructor defaults the seed to config.ionRefreshToken, so "no seed" means clearing that too. */
function withoutSeed(): IonTokenStore {
  config.ionRefreshToken = undefined;
  return new IonTokenStore(storePath, undefined, BASE);
}

const seedFromEnv = config.ionRefreshToken;
afterEach(() => {
  config.ionRefreshToken = seedFromEnv;
});

const readStore = async () => JSON.parse(await readFile(storePath, "utf8")) as Record<string, unknown>;

describe("IonTokenStore", () => {
  it("is unconfigured without a seed or stored tokens, and says how to fix it", async () => {
    const store = withoutSeed();
    await store.load();
    expect(store.configured).toBe(false);
    await expect(store.getAccessToken()).rejects.toThrow(TokenError);
    await expect(store.getAccessToken()).rejects.toThrow(/Set ION_REFRESH_TOKEN/);
    expect(ion.calls).toHaveLength(0);
  });

  it("seeds from ION_REFRESH_TOKEN and persists the seed immediately", async () => {
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await store.load();
    expect(store.configured).toBe(true);
    const saved = await readStore();
    expect(saved).toMatchObject({ seedHash: sha256("seed-1"), refreshToken: "seed-1" });
    expect(saved).not.toHaveProperty("accessToken");
  });

  it("writes the store readable only by the owner", async () => {
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await store.load();
    expect((await stat(storePath)).mode & 0o777).toBe(0o600);
  });

  it("exchanges the refresh token and persists the rotated one", async () => {
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await expect(store.getAccessToken()).resolves.toBe("access-1");

    const [call] = ion.tokenCalls();
    expect(call.method).toBe("POST");
    expect(call.url.href).toBe(`${BASE}/oauth/token`);
    expect(call.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(new URLSearchParams(call.body).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(call.body).get("refresh_token")).toBe("seed-1");

    expect(await readStore()).toMatchObject({
      seedHash: sha256("seed-1"),
      refreshToken: "refresh-1",
      accessToken: "access-1"
    });
  });

  it("reuses a valid access token without calling Ion again", async () => {
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await store.getAccessToken();
    await expect(store.getAccessToken()).resolves.toBe("access-1");
    expect(ion.tokenCalls()).toHaveLength(1);
  });

  it("refreshes again once the access token is within 5 minutes of expiry", async () => {
    jest.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z"), doNotFake: ["nextTick", "setImmediate"] });
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await store.getAccessToken(); // expires_in 7200s
    jest.setSystemTime(new Date("2026-01-01T01:54:00Z"));
    await expect(store.getAccessToken()).resolves.toBe("access-1");
    jest.setSystemTime(new Date("2026-01-01T01:56:00Z"));
    await expect(store.getAccessToken()).resolves.toBe("access-2");
    expect(new URLSearchParams(ion.tokenCalls()[1].body).get("refresh_token")).toBe("refresh-1");
  });

  it("shares one in-flight refresh between concurrent callers (refresh tokens are single-use)", async () => {
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await store.load(); // index.ts loads the store at startup, before any tool call
    const tokens = await Promise.all([store.getAccessToken(), store.getAccessToken(), store.getAccessToken()]);
    expect(tokens).toEqual(["access-1", "access-1", "access-1"]);
    expect(ion.tokenCalls()).toHaveLength(1);
  });

  it("forces a refresh after invalidateAccessToken()", async () => {
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await store.getAccessToken();
    store.invalidateAccessToken();
    await expect(store.getAccessToken()).resolves.toBe("access-2");
  });

  it("prefers rotated tokens from the store over the seed they descend from", async () => {
    await new IonTokenStore(storePath, "seed-1", BASE).getAccessToken();

    const restarted = new IonTokenStore(storePath, "seed-1", BASE);
    await restarted.load();
    restarted.invalidateAccessToken();
    await restarted.getAccessToken();
    expect(new URLSearchParams(ion.tokenCalls()[1].body).get("refresh_token")).toBe("refresh-1");
  });

  it("discards stored tokens when ION_REFRESH_TOKEN changes", async () => {
    await new IonTokenStore(storePath, "seed-1", BASE).getAccessToken();

    const reseeded = new IonTokenStore(storePath, "seed-2", BASE);
    await reseeded.getAccessToken();
    expect(new URLSearchParams(ion.tokenCalls()[1].body).get("refresh_token")).toBe("seed-2");
    expect(await readStore()).toMatchObject({ seedHash: sha256("seed-2"), refreshToken: "refresh-2" });
  });

  it("uses stored tokens when no seed is set", async () => {
    await new IonTokenStore(storePath, "seed-1", BASE).getAccessToken();
    const store = withoutSeed();
    await store.load();
    expect(store.configured).toBe(true);
    await expect(store.getAccessToken()).resolves.toBe("access-1");
  });

  it("falls back to the seed when the store file is corrupt", async () => {
    await writeFile(join(dir, "bad.json"), "{not json");
    const store = new IonTokenStore(join(dir, "bad.json"), "seed-1", BASE);
    await store.load();
    expect(store.configured).toBe(true);
    await expect(store.getAccessToken()).resolves.toBe("access-1");
  });

  it("keeps the refresh token when Ion doesn't rotate it", async () => {
    ion.restore();
    ion = installFakeIon();
    globalThis.fetch = (async () => json({ access_token: "only-access", expires_in: "3600" })) as typeof fetch;
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await expect(store.getAccessToken()).resolves.toBe("only-access");
    expect(await readStore()).toMatchObject({ refreshToken: "seed-1", accessToken: "only-access" });
  });

  it.each([400, 401])("explains how to re-issue the token when Ion answers HTTP %i", async status => {
    globalThis.fetch = (async () => json({ error: "invalid_grant", error_description: "Token expired" }, status)) as typeof fetch;
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    const error = (await store.getAccessToken().catch(e => e)) as Error;
    expect(error).toBeInstanceOf(TokenError);
    expect(error.message).toContain(`HTTP ${status}: Token expired`);
    expect(error.message).toContain("Generate a new one in the StreamOne Ion portal");
  });

  it("reports other token endpoint failures with the raw body", async () => {
    globalThis.fetch = (async () => text("<html>Bad gateway</html>", 502)) as typeof fetch;
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await expect(store.getAccessToken()).rejects.toThrow("StreamOne Ion token endpoint returned HTTP 502: <html>Bad gateway</html>");
  });

  it("treats a 200 without access_token as a failure", async () => {
    globalThis.fetch = (async () => json({ token_type: "Bearer" })) as typeof fetch;
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await expect(store.getAccessToken()).rejects.toThrow(TokenError);
  });

  it("wraps network errors", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await expect(store.getAccessToken()).rejects.toThrow("Could not reach the StreamOne Ion token endpoint: TypeError: fetch failed");
  });

  it("lets a later call retry after a failed refresh", async () => {
    let fail = true;
    globalThis.fetch = (async () =>
      fail ? text("down", 503) : json({ access_token: "recovered", refresh_token: "r2" })) as typeof fetch;
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    await expect(store.getAccessToken()).rejects.toThrow(TokenError);
    fail = false;
    await expect(store.getAccessToken()).resolves.toBe("recovered");
  });

  it("logs loudly but still returns the token if persisting fails", async () => {
    await writeFile(join(dir, "file"), "");
    const store = new IonTokenStore(join(dir, "file", "tokens.json"), "seed-1", BASE);
    await expect(store.getAccessToken()).resolves.toBe("access-1");
    expect(stderr.mock.calls.join("")).toContain("FAILED TO PERSIST ION TOKENS");
  });

  it("reports status without exposing tokens", async () => {
    const store = new IonTokenStore(storePath, "seed-1", BASE);
    expect(store.status()).toMatchObject({ configured: false, accessTokenValid: false });
    await store.getAccessToken();
    const status = store.status();
    expect(status).toMatchObject({ configured: true, accessTokenValid: true });
    expect(typeof status.accessTokenExpiresAt).toBe("string");
    expect(JSON.stringify(status)).not.toContain("access-1");
    expect(JSON.stringify(status)).not.toContain("refresh-1");
  });

  describe("keepalive", () => {
    const originalHours = config.ionTokenKeepaliveHours;
    afterEach(() => {
      config.ionTokenKeepaliveHours = originalHours;
    });

    it("rotates the refresh token once it is older than ION_TOKEN_KEEPALIVE_HOURS", async () => {
      jest.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
      config.ionTokenKeepaliveHours = 1;
      const store = new IonTokenStore(storePath, "seed-1", BASE);
      await store.load();
      store.startKeepalive();
      store.startKeepalive(); // idempotent: one timer only

      await jest.advanceTimersByTimeAsync(45 * 60_000); // 45 min: seed still fresh
      expect(ion.tokenCalls()).toHaveLength(0);

      await jest.advanceTimersByTimeAsync(30 * 60_000); // 75 min: past 1 hour
      expect(ion.tokenCalls()).toHaveLength(1);
      await expect(store.getAccessToken()).resolves.toBe("access-1"); // the keepalive's token, no extra call

      await jest.advanceTimersByTimeAsync(30 * 60_000); // freshly rotated: no further refresh yet
      expect(ion.tokenCalls()).toHaveLength(1);
    });

    it("logs instead of crashing when the keepalive refresh fails", async () => {
      jest.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
      config.ionTokenKeepaliveHours = 1;
      globalThis.fetch = (async () => text("down", 503)) as typeof fetch;
      const store = new IonTokenStore(storePath, "seed-1", BASE);
      await store.load();
      store.startKeepalive();
      await jest.advanceTimersByTimeAsync(90 * 60_000);
      expect(stderr.mock.calls.join("")).toContain("Keepalive token refresh failed");
    });

    it("is disabled when ION_TOKEN_KEEPALIVE_HOURS is 0", async () => {
      jest.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
      config.ionTokenKeepaliveHours = 0;
      const store = new IonTokenStore(storePath, "seed-1", BASE);
      await store.load();
      store.startKeepalive();
      await jest.advanceTimersByTimeAsync(48 * 3_600_000);
      expect(ion.tokenCalls()).toHaveLength(0);
    });
  });
});
