import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { config } from "../config.js";
import { tokenStore } from "../ion/tokenStore.js";
import { defineTool, READ } from "./common.js";

export function registerAccountTools(server: McpServer): void {
  defineTool(
    server,
    "ion_check_connection",
    {
      title: "Check StreamOne Ion Connection",
      description:
        "Check that the server can authenticate to StreamOne Ion: obtains an access token, validates it with Ion, and reports the default account ID and whether write tools are enabled. Use this first when other tools fail with auth errors.",
      inputSchema: z.strictObject({}),
      annotations: READ
    },
    async (_args, signal) => {
      const token = await tokenStore.getAccessToken();
      const response = await fetch(`${config.ionBaseUrl}/oauth/validateAccess`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ access_token: token }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      });
      const text = await response.text();
      let validation: unknown = text;
      try {
        validation = JSON.parse(text);
      } catch {
        // keep raw text
      }
      return {
        ok: response.ok,
        baseUrl: config.ionBaseUrl,
        defaultAccountId: config.ionAccountId ?? null,
        readOnly: config.readOnly,
        token: tokenStore.status(),
        validation
      };
    }
  );
}
