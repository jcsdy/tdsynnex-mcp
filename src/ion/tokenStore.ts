/**
 * StreamOne Ion OAuth token management.
 *
 * Ion issues access tokens valid for 2 hours and refresh tokens valid for 32 days.
 * Refresh tokens are SINGLE-USE: every refresh returns a new refresh token and the old
 * one stops working. So the latest refresh token must be persisted (to a Docker volume)
 * before it's needed again, and refreshes must never run concurrently.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { config } from "../config.js";
import { log } from "../log.js";

interface StoredTokens {
  /** sha256 of the ION_REFRESH_TOKEN seed this state descends from; a new seed resets the state. */
  seedHash: string;
  refreshToken: string;
  refreshTokenIssuedAt: number;
  accessToken?: string;
  accessTokenExpiresAt?: number;
}

interface OAuthTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number | string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

/** Refresh this long before the access token actually expires. */
const EXPIRY_MARGIN_MS = 5 * 60_000;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export class TokenError extends Error {}

export class IonTokenStore {
  private state: StoredTokens | undefined;
  private loaded = false;
  private refreshing: Promise<string> | undefined;
  private keepaliveTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly path: string = config.ionTokenStore,
    private readonly seed: string | undefined = config.ionRefreshToken,
    private readonly baseUrl: string = config.ionBaseUrl
  ) {}

  /** Loads persisted tokens, preferring them over the env seed unless the seed has changed. */
  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;

    let stored: StoredTokens | undefined;
    try {
      stored = JSON.parse(await readFile(this.path, "utf8")) as StoredTokens;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        log.warn("Could not read token store; falling back to ION_REFRESH_TOKEN", {
          path: this.path,
          error: String(error)
        });
      }
    }

    if (this.seed) {
      const seedHash = sha256(this.seed);
      if (stored?.seedHash === seedHash && stored.refreshToken) {
        this.state = stored;
        log.info("Loaded rotated Ion tokens from store", { path: this.path });
      } else {
        this.state = { seedHash, refreshToken: this.seed, refreshTokenIssuedAt: Date.now() };
        log.info(stored ? "ION_REFRESH_TOKEN changed; discarding stored tokens" : "Using ION_REFRESH_TOKEN seed", {
          path: this.path
        });
        await this.persist();
      }
    } else if (stored?.refreshToken) {
      this.state = stored;
      log.info("Loaded Ion tokens from store (no ION_REFRESH_TOKEN set)", { path: this.path });
    }
  }

  get configured(): boolean {
    return Boolean(this.state?.refreshToken);
  }

  /** Returns a valid access token, refreshing (once, single-flight) if needed. */
  async getAccessToken(): Promise<string> {
    await this.load();
    const state = this.requireState();
    if (state.accessToken && state.accessTokenExpiresAt && state.accessTokenExpiresAt - EXPIRY_MARGIN_MS > Date.now()) {
      return state.accessToken;
    }
    return this.refresh();
  }

  /** Forget the cached access token (e.g. after the API answered 401). */
  invalidateAccessToken(): void {
    if (this.state) {
      this.state.accessToken = undefined;
      this.state.accessTokenExpiresAt = undefined;
    }
  }

  /** Exchanges the current refresh token. Concurrent callers share one in-flight exchange. */
  refresh(): Promise<string> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  /**
   * Periodically rotates the refresh token so an idle server never reaches the 32-day expiry.
   */
  startKeepalive(): void {
    const hours = config.ionTokenKeepaliveHours;
    if (hours <= 0 || this.keepaliveTimer) return;
    const maxAgeMs = hours * 3_600_000;
    this.keepaliveTimer = setInterval(() => {
      if (!this.state) return;
      if (Date.now() - this.state.refreshTokenIssuedAt < maxAgeMs) return;
      this.refresh().catch(error => log.error("Keepalive token refresh failed", { error: String(error) }));
    }, 15 * 60_000);
    this.keepaliveTimer.unref();
  }

  status(): Record<string, unknown> {
    return {
      configured: this.configured,
      accessTokenValid: Boolean(
        this.state?.accessToken && this.state.accessTokenExpiresAt && this.state.accessTokenExpiresAt > Date.now()
      ),
      accessTokenExpiresAt: this.state?.accessTokenExpiresAt
        ? new Date(this.state.accessTokenExpiresAt).toISOString()
        : undefined,
      refreshTokenIssuedAt: this.state ? new Date(this.state.refreshTokenIssuedAt).toISOString() : undefined
    };
  }

  private requireState(): StoredTokens {
    if (!this.state) {
      throw new TokenError(
        "StreamOne Ion credentials are not configured. Set ION_REFRESH_TOKEN (StreamOne Ion portal: Settings > Users > Edit > OAuth credentials > Request New Credentials) and restart the server."
      );
    }
    return this.state;
  }

  private async doRefresh(): Promise<string> {
    const state = this.requireState();
    const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: state.refreshToken });

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body,
        signal: AbortSignal.timeout(30_000)
      });
    } catch (error) {
      throw new TokenError(`Could not reach the StreamOne Ion token endpoint: ${String(error)}`);
    }

    const text = await response.text();
    let data: OAuthTokenResponse = {};
    try {
      data = JSON.parse(text) as OAuthTokenResponse;
    } catch {
      // non-JSON error page
    }

    if (!response.ok || !data.access_token) {
      const reason = data.error_description ?? data.error ?? text.slice(0, 300);
      log.error("Ion token refresh failed", { status: response.status, reason });
      if (response.status === 400 || response.status === 401) {
        throw new TokenError(
          `StreamOne Ion rejected the refresh token (HTTP ${response.status}: ${reason}). Refresh tokens are single-use and expire after 32 days. Generate a new one in the StreamOne Ion portal, set ION_REFRESH_TOKEN, and restart the server.`
        );
      }
      throw new TokenError(`StreamOne Ion token endpoint returned HTTP ${response.status}: ${reason}`);
    }

    const expiresInSec = Number(data.expires_in ?? 7200) || 7200;
    const now = Date.now();
    this.state = {
      seedHash: state.seedHash,
      refreshToken: data.refresh_token ?? state.refreshToken,
      refreshTokenIssuedAt: data.refresh_token ? now : state.refreshTokenIssuedAt,
      accessToken: data.access_token,
      accessTokenExpiresAt: now + expiresInSec * 1000
    };
    await this.persist();
    log.info("Refreshed Ion access token", { expiresInSec, rotated: Boolean(data.refresh_token) });
    return data.access_token;
  }

  /** Atomic write (temp file + rename), readable only by the server's user. */
  private async persist(): Promise<void> {
    if (!this.state) return;
    try {
      await mkdir(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
      await rename(tmp, this.path);
    } catch (error) {
      // Losing a rotated refresh token means re-seeding by hand, so make this loud.
      log.error("FAILED TO PERSIST ION TOKENS: the rotated refresh token will be lost on restart", {
        path: this.path,
        error: String(error)
      });
    }
  }
}

export const tokenStore = new IonTokenStore();
