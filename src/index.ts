#!/usr/bin/env node
/**
 * TD SYNNEX StreamOne Ion MCP server.
 *
 * Streamable HTTP (default, for Docker / Cloudflare Tunnel) or stdio (TRANSPORT=stdio).
 */
import { readFileSync } from "node:fs";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { authEnabled, authMethods, requireAuth } from "./auth.js";
import { config } from "./config.js";
import { tokenStore } from "./ion/tokenStore.js";
import { log } from "./log.js";
import { registerAccountTools } from "./tools/account.js";
import { registerCartTools } from "./tools/carts.js";
import { registerCatalogTools } from "./tools/catalog.js";
import { registerCustomerTools } from "./tools/customers.js";
import { registerSubscriptionAndOrderTools } from "./tools/orders.js";
import { registerReportTools } from "./tools/reports.js";

const SERVER_NAME = "tdsynnex-mcp";
/**
 * Version: APP_VERSION (set by the Docker build from the release tag), else package.json.
 */
function resolveVersion(): string {
  const fromEnv = process.env.APP_VERSION?.trim().replace(/^v/, "");
  if (fromEnv) return fromEnv;
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}
const SERVER_VERSION = resolveVersion();

const INSTRUCTIONS = `Tools for TD SYNNEX StreamOne Ion (cloud marketplace for resellers): customers, product catalog, subscriptions, orders, carts, provisioning templates and billing reports.
- account_id is optional on every tool; the server's default reseller account is used when omitted.
- IDs: customer and account IDs are numeric. Subscription "id" from ion_list_subscriptions is the internal ID for ion_get_subscription.
- Ordering (ion_create_order, ion_checkout_cart) places real, billable orders: always confirm product, plan, quantity and customer with the user first.
- If calls fail with auth errors, run ion_check_connection.`;

/** Builds a fresh server per HTTP request (stateless) or once for stdio. */
function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  registerAccountTools(server);
  registerCustomerTools(server);
  registerCatalogTools(server);
  registerSubscriptionAndOrderTools(server);
  registerCartTools(server);
  registerReportTools(server);
  return server;
}

async function main(): Promise<void> {
  await tokenStore.load();
  if (!tokenStore.configured) {
    log.warn("No StreamOne Ion credentials: set ION_REFRESH_TOKEN. Tools will return a configuration error until then.");
  }
  if (!config.ionAccountId) {
    log.warn("ION_ACCOUNT_ID is not set: every tool call will need an explicit account_id.");
  }
  tokenStore.startKeepalive();

  if (config.transport === "stdio") {
    serveStdio(createServer);
    log.info(`${SERVER_NAME} running on stdio`, { readOnly: config.readOnly });
    return;
  }

  if (!authEnabled && !config.allowUnauthenticated) {
    log.error(
      "Refusing to start the HTTP server without authentication. Configure CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD (Cloudflare Access) and/or MCP_BEARER_TOKEN, or set ALLOW_UNAUTHENTICATED=true if the port is only reachable from a trusted network."
    );
    process.exit(1);
  }

  const handler = createMcpHandler(createServer, {
    onerror: error => log.error("MCP handler error", { error: String(error) })
  });
  const app = createMcpExpressApp({
    host: config.host,
    ...(config.allowedHosts.length > 0 ? { allowedHosts: config.allowedHosts } : {})
  });
  app.set("trust proxy", true);
  app.disable("x-powered-by");

  // Unauthenticated liveness probe (no secrets, no upstream calls)
  // /healthz kept as an alias for anything configured before the rename
  app.get(["/health", "/healthz"], (_req, res) => {
    res.json({ status: "ok", name: SERVER_NAME, version: SERVER_VERSION, ionConfigured: tokenStore.configured });
  });

  const nodeHandler = toNodeHandler(handler);
  app.all(config.mcpPath, requireAuth(), (req, res) => {
    void nodeHandler(req, res, req.body);
  });

  app.listen(config.port, config.host, () => {
    log.info(`${SERVER_NAME} ${SERVER_VERSION} listening`, {
      url: `http://${config.host}:${config.port}${config.mcpPath}`,
      auth: authEnabled ? authMethods : "DISABLED (ALLOW_UNAUTHENTICATED=true)",
      allowedHosts: config.allowedHosts.length > 0 ? config.allowedHosts : "any",
      readOnly: config.readOnly
    });
  });
}

main().catch(error => {
  log.error("Fatal startup error", { error: String(error) });
  process.exit(1);
});
