/**
 * Self-check: starts a mock Ion API and the built server over HTTP, then exercises auth,
 * token rotation/persistence and a selection of tools. Exits non-zero on any failure.
 *
 *   npm run build && npm run smoke
 */
import { strict as assert } from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { revokeAccessTokens, startMockIon, stats } from "./mock-ion.js";

const MOCK_PORT = 4510;
const MCP_PORT = 4511;
const TOKEN = "test-bearer-token-0123456789";
const dataDir = await mkdtemp(join(tmpdir(), "ion-mcp-"));
const storePath = join(dataDir, "tokens.json");

const mock = await startMockIon(MOCK_PORT);

function startServer(extraEnv: Record<string, string> = {}): Promise<ChildProcess> {
  const child = spawn("node", ["dist/index.js"], {
    env: {
      PATH: process.env.PATH ?? "",
      TRANSPORT: "http",
      HOST: "127.0.0.1",
      PORT: String(MCP_PORT),
      ION_BASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
      ION_REFRESH_TOKEN: "seed-refresh-token",
      ION_ACCOUNT_ID: "555",
      ION_TOKEN_STORE: storePath,
      MCP_BEARER_TOKEN: TOKEN,
      CHARACTER_LIMIT: "5000",
      READ_ONLY: "false",
      ...extraEnv
    },
    stdio: ["ignore", "ignore", "pipe"]
  });
  return new Promise((resolve, reject) => {
    child.stderr!.on("data", (d: Buffer) => {
      const s = d.toString();
      if (process.env.DEBUG) process.stderr.write(s);
      if (s.includes("listening")) resolve(child);
    });
    child.on("exit", code => reject(new Error(`server exited ${code}`)));
  });
}

async function connect(token?: string) {
  const client = new Client({ name: "smoke", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${MCP_PORT}/mcp`), {
      requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined
    })
  );
  return client;
}

const text = (r: { content?: unknown }) => ((r.content as { text: string }[])[0]?.text ?? "");

let server = await startServer();
try {
  // ---- inbound auth ----
  const noAuth = await fetch(`http://127.0.0.1:${MCP_PORT}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
  });
  assert.equal(noAuth.status, 401, "request without bearer must be rejected");
  const badAuth = await fetch(`http://127.0.0.1:${MCP_PORT}/mcp`, {
    method: "POST",
    headers: { authorization: "Bearer wrong", "content-type": "application/json" },
    body: "{}"
  });
  assert.equal(badAuth.status, 401, "wrong bearer must be rejected");
  const health = await fetch(`http://127.0.0.1:${MCP_PORT}/health`);
  assert.equal(health.status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${MCP_PORT}/healthz`)).status, 200, "/healthz alias");

  const client = await connect(TOKEN);
  const { tools } = await client.listTools();
  console.error(`tools: ${tools.length}`);
  assert.ok(tools.length >= 40, "expected the full tool set");
  for (const tool of tools) {
    assert.ok(tool.name.startsWith("ion_"), `${tool.name} prefix`);
    assert.ok(tool.description && tool.annotations, `${tool.name} needs description + annotations`);
  }

  // ---- token flow ----
  const check = await client.callTool({ name: "ion_check_connection", arguments: {} });
  assert.ok(!check.isError, text(check));
  assert.match(text(check), /"valid":true/);
  const stored = JSON.parse(await readFile(storePath, "utf8"));
  assert.equal(stored.refreshToken, "refresh-1", "rotated refresh token must be persisted");

  // ---- list with truncation ----
  const list = await client.callTool({ name: "ion_list_customers", arguments: { page_size: 50 } });
  assert.ok(!list.isError, text(list));
  assert.ok(text(list).length <= 5000, "must respect CHARACTER_LIMIT");
  assert.match(text(list), /_truncated/);
  assert.match(text(list), /nextPageToken/);

  // ---- 401 from upstream -> refresh + retry ----
  revokeAccessTokens();
  const get = await client.callTool({ name: "ion_get_customer", arguments: { customer_id: 42 } });
  assert.ok(!get.isError, text(get));
  assert.match(text(get), /Contoso/);
  assert.equal(JSON.parse(await readFile(storePath, "utf8")).refreshToken, "refresh-2");

  // ---- error mapping ----
  const missing = await client.callTool({ name: "ion_get_customer", arguments: { customer_id: "404" } });
  assert.equal(missing.isError, true);
  assert.match(text(missing), /Not found/);

  // ---- validation ----
  const invalid = await client.callTool({ name: "ion_get_customer", arguments: { customer_id: "abc" } });
  assert.equal(invalid.isError, true, "non-numeric customer id must be rejected");

  // ---- query mapping + pagination fields ----
  const subs = await client.callTool({
    name: "ion_list_subscriptions",
    arguments: { customer_id: 7, status: "ACTIVE", end_date_relative: "LAST_MONTH", limit: 2 }
  });
  const subsData = JSON.parse(text(subs));
  assert.equal(subsData.items[0].query.subscriptionStatus, "ACTIVE");
  assert.equal(subsData.items[0].query["endDateRange.relativeDateRange"], "LAST_MONTH");
  assert.equal(subsData.items[0].query["pagination.limit"], "2");
  assert.equal(subsData.has_more, true);
  assert.equal(subsData.next_offset, 2);

  // ---- CSV ----
  const csv = await client.callTool({ name: "ion_get_report_csv", arguments: { report_id: "9", max_rows: 10 } });
  assert.match(text(csv), /^id,customer,amount/);
  assert.match(text(csv), /Showing 10 of 50/);

  // ---- order body mapping ----
  const order = await client.callTool({
    name: "ion_create_order",
    arguments: {
      customer_id: 7,
      items: [{ action: "CREATE", product_id: "p", sku_id: "s", plan_id: "pl", quantity: 3, attributes: [{ name: "domain", value: "x.com" }] }]
    }
  });
  const orderData = JSON.parse(text(order));
  assert.deepEqual(orderData.received.orderItems[0].attributes, [{ name: "domain", value: "x.com" }]);
  assert.equal(orderData.received.orderItems[0].planId, "pl");

  await client.close();
  server.kill();

  // ---- restart: uses persisted token, no new refresh needed ----
  const before = stats.refreshes;
  server = await startServer();
  const client2 = await connect(TOKEN);
  const again = await client2.callTool({ name: "ion_get_customer", arguments: { customer_id: 1 } });
  assert.ok(!again.isError, text(again));
  assert.equal(stats.refreshes, before, "persisted access token should be reused after restart");
  await client2.close();
  server.kill();

  // ---- read-only is the default and hides write tools ----
  server = await startServer({ READ_ONLY: "" });
  const client3 = await connect(TOKEN);
  const ro = await client3.listTools();
  assert.ok(ro.tools.every(t => t.annotations?.readOnlyHint), "READ_ONLY must hide write tools");
  console.error(`read-only tools: ${ro.tools.length}`);
  await client3.close();
  server.kill();

  // ---- refuses to start without auth ----
  await assert.rejects(startServer({ MCP_BEARER_TOKEN: "" }), /server exited 1/);

  console.error("Smoke test passed");
} finally {
  server.kill();
  mock.close();
}
