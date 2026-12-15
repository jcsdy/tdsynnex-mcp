/**
 * Builds the server's tool set and connects an MCP client to it over an in-memory transport.
 * Mirrors createServer() in src/index.ts, which isn't importable (it starts the server).
 */
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAccountTools } from "../../src/tools/account.js";
import { registerCartTools } from "../../src/tools/carts.js";
import { registerCatalogTools } from "../../src/tools/catalog.js";
import { registerCustomerTools } from "../../src/tools/customers.js";
import { registerSubscriptionAndOrderTools } from "../../src/tools/orders.js";
import { registerReportTools } from "../../src/tools/reports.js";

export function createTestServer(): McpServer {
  const server = new McpServer({ name: "tdsynnex-mcp", version: "0.0.0-test" });
  registerAccountTools(server);
  registerCustomerTools(server);
  registerCatalogTools(server);
  registerSubscriptionAndOrderTools(server);
  registerCartTools(server);
  registerReportTools(server);
  return server;
}

export async function connectClient(server: McpServer = createTestServer()) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "jest", version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    }
  };
}

type ToolResultLike = { content?: unknown; isError?: unknown };

/** All text blocks of a tool result, joined. */
export const resultText = (result: ToolResultLike) =>
  ((result.content as { type: string; text?: string }[] | undefined) ?? [])
    .filter(block => block.type === "text")
    .map(block => block.text ?? "")
    .join("\n");

/** The first text block parsed as JSON. */
export const resultJson = (result: ToolResultLike) =>
  JSON.parse(((result.content as { text: string }[])[0]).text) as unknown;
