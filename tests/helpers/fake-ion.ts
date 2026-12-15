/**
 * Replaces global fetch with an in-process fake of the StreamOne Ion API.
 *
 * - POST /oauth/token issues access-N / refresh-N tokens (like the real single-use rotation).
 * - POST /oauth/validateAccess answers { valid: true }.
 * - Every other request goes to the handler (default: 200 with { ok: true }).
 */
import { jest } from "@jest/globals";

export interface IonCall {
  method: string;
  url: URL;
  path: string;
  query: Record<string, string>;
  headers: Headers;
  body: string;
  json: unknown;
}

export type IonHandler = (call: IonCall) => Response | Promise<Response>;

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export const text = (body: string, status = 200, contentType = "text/plain") =>
  new Response(body, { status, headers: { "content-type": contentType } });

export interface FakeIon {
  calls: IonCall[];
  /** Calls other than the OAuth endpoints. */
  apiCalls(): IonCall[];
  lastApiCall(): IonCall;
  tokenCalls(): IonCall[];
  setHandler(handler: IonHandler): void;
  restore(): void;
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export function installFakeIon(handler: IonHandler = () => json({ ok: true })): FakeIon {
  const original = globalThis.fetch;
  const calls: IonCall[] = [];
  let current = handler;
  let issued = 0;

  const fake = jest.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    init?.signal?.throwIfAborted();
    const body = init?.body === undefined || init.body === null ? "" : String(init.body);
    const call: IonCall = {
      method: init?.method ?? "GET",
      url,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: new Headers(init?.headers),
      body,
      json: parse(body)
    };
    calls.push(call);

    if (url.pathname === "/oauth/token") {
      issued++;
      return json({ access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, expires_in: 7200 });
    }
    if (url.pathname === "/oauth/validateAccess") return json({ valid: true });
    return current(call);
  });
  globalThis.fetch = fake as typeof fetch;

  const isApi = (c: IonCall) => !c.path.startsWith("/oauth/");
  return {
    calls,
    apiCalls: () => calls.filter(isApi),
    lastApiCall: () => {
      const api = calls.filter(isApi);
      if (api.length === 0) throw new Error("no Ion API call was made");
      return api[api.length - 1];
    },
    tokenCalls: () => calls.filter(c => c.path === "/oauth/token"),
    setHandler: h => {
      current = h;
    },
    restore: () => {
      globalThis.fetch = original;
    }
  };
}
