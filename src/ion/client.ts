/**
 * Thin client for the StreamOne Ion v3 REST API. Every tool goes through ionRequest().
 */
import { config } from "../config.js";
import { log } from "../log.js";
import { tokenStore } from "./tokenStore.js";

export type QueryValue = string | number | boolean | undefined | null;

export interface IonRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path below the base URL, e.g. `/api/v3/accounts/123/customers`. */
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  signal?: AbortSignal;
}

export class IonApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string
  ) {
    super(httpErrorMessage(status, detail));
  }
}

function httpErrorMessage(status: number, detail: string): string {
  const suffix = detail ? ` Upstream said: ${detail}` : "";
  switch (status) {
    case 400:
      return `StreamOne Ion rejected the request as invalid (HTTP 400). Check the arguments, required fields and ID formats.${suffix}`;
    case 401:
      return `StreamOne Ion rejected the access token (HTTP 401). If this persists, the refresh token may need to be re-issued in the Ion portal.${suffix}`;
    case 403:
      return `Permission denied (HTTP 403). The API user may not have access to this account, customer or feature.${suffix}`;
    case 404:
      return `Not found (HTTP 404). Check the IDs; list tools (e.g. ion_list_customers, ion_list_orders) return valid ones.${suffix}`;
    case 409:
      return `Conflict (HTTP 409): the resource is in a state that doesn't allow this operation.${suffix}`;
    case 429:
      return `Rate limited by StreamOne Ion (HTTP 429). Wait a minute before retrying.${suffix}`;
    default:
      return status >= 500
        ? `StreamOne Ion had a server error (HTTP ${status}). Try again shortly.${suffix}`
        : `StreamOne Ion returned HTTP ${status}.${suffix}`;
  }
}

/** Pulls a short human-readable message out of an Ion error body. */
function extractDetail(text: string): string {
  if (!text) return "";
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    const candidate = data.message ?? data.error_description ?? data.error ?? data.detail ?? data.errors;
    const message = typeof candidate === "string" ? candidate : JSON.stringify(candidate ?? data);
    return message.slice(0, 1000);
  } catch {
    return text.replace(/\s+/g, " ").slice(0, 500);
  }
}

function buildUrl(path: string, query?: Record<string, QueryValue>): URL {
  const url = new URL(`${config.ionBaseUrl}${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

/**
 * Calls the Ion API with a fresh access token. Retries once with a new token on 401.
 * Returns parsed JSON, the raw text for non-JSON responses, or null for empty bodies.
 */
export async function ionRequest<T = unknown>(request: IonRequest): Promise<T> {
  const url = buildUrl(request.path, request.query);
  const method = request.method ?? "GET";

  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await tokenStore.getAccessToken();
    const signals = [AbortSignal.timeout(config.ionRequestTimeoutMs)];
    if (request.signal) signals.push(request.signal);

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json, text/csv;q=0.9, */*;q=0.5",
          ...(request.body !== undefined ? { "Content-Type": "application/json" } : {})
        },
        body: request.body !== undefined ? JSON.stringify(request.body) : undefined,
        signal: AbortSignal.any(signals)
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new Error(
          `StreamOne Ion did not respond within ${Math.round(config.ionRequestTimeoutMs / 1000)}s. Try again, or narrow the request (smaller page size, shorter date range).`
        );
      }
      throw error;
    }

    log.debug("Ion API call", { method, path: url.pathname, status: response.status });

    if (response.status === 401 && attempt === 0) {
      tokenStore.invalidateAccessToken();
      continue;
    }

    const text = await response.text();
    if (!response.ok) throw new IonApiError(response.status, extractDetail(text));
    if (!text) return null as T;

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("json") || /^[[{]/.test(text.trimStart())) {
      try {
        return JSON.parse(text) as T;
      } catch {
        // fall through to raw text
      }
    }
    return text as T;
  }
  throw new Error("unreachable");
}

/** Resolves the reseller account ID from the tool argument or ION_ACCOUNT_ID. */
export function resolveAccountId(accountId: string | number | undefined): string {
  const resolved = accountId ?? config.ionAccountId;
  if (resolved === undefined || resolved === "") {
    throw new Error(
      "No account_id given and ION_ACCOUNT_ID is not set. Pass account_id (your StreamOne Ion reseller account ID) or set ION_ACCOUNT_ID on the server."
    );
  }
  return encodeURIComponent(String(resolved));
}

/** Encodes a path segment. */
export const seg = (value: string | number) => encodeURIComponent(String(value));
