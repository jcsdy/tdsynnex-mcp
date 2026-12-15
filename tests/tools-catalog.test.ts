// The tool list a client sees: names, metadata, annotations and READ_ONLY gating.
import { afterEach, describe, expect, it } from "@jest/globals";
import { config } from "../src/config.js";
import { connectClient } from "./helpers/mcp.js";

const originalReadOnly = config.readOnly;
afterEach(() => {
  config.readOnly = originalReadOnly;
});

async function listTools(readOnly: boolean) {
  config.readOnly = readOnly; // defineTool checks this when tools are registered
  const session = await connectClient();
  try {
    return (await session.client.listTools()).tools;
  } finally {
    await session.close();
  }
}

const WRITE_TOOLS = [
  "ion_add_cart_item",
  "ion_cancel_order",
  "ion_checkout_cart",
  "ion_create_cart",
  "ion_create_customer",
  "ion_create_order",
  "ion_delete_cart",
  "ion_delete_cart_item",
  "ion_delete_report",
  "ion_link_customer_cloud_provider",
  "ion_provision_customer_cloud_provider",
  "ion_refresh_report_cache",
  "ion_save_report",
  "ion_set_product_enabled",
  "ion_update_cart",
  "ion_update_cart_item",
  "ion_update_customer",
  "ion_update_product_programs"
];

describe("tool catalog", () => {
  it("exposes 45 tools with writes enabled", async () => {
    const tools = await listTools(false);
    expect(tools).toHaveLength(45);
    expect(new Set(tools.map(t => t.name)).size).toBe(45);
  });

  it("hides exactly the write tools in read-only mode (the default)", async () => {
    const all = (await listTools(false)).map(t => t.name);
    const readOnly = (await listTools(true)).map(t => t.name);
    expect(readOnly).toHaveLength(27);
    expect(all.filter(name => !readOnly.includes(name)).sort()).toEqual(WRITE_TOOLS);
  });

  it("names every tool ion_<verb>_<noun> in snake_case", async () => {
    for (const tool of await listTools(false)) expect(tool.name).toMatch(/^ion_[a-z]+(_[a-z]+)+$/);
  });

  it("gives every tool a title, a description and an object input schema", async () => {
    for (const tool of await listTools(false)) {
      expect(tool.title).toBeTruthy();
      expect(tool.annotations?.title).toBe(tool.title);
      expect((tool.description ?? "").length).toBeGreaterThan(20);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  it("annotates every tool, and only write tools are non-read-only", async () => {
    for (const tool of await listTools(false)) {
      const a = tool.annotations ?? {};
      expect(typeof a.readOnlyHint).toBe("boolean");
      expect(typeof a.destructiveHint).toBe("boolean");
      expect(typeof a.idempotentHint).toBe("boolean");
      expect(a.openWorldHint).toBe(true);
      expect(a.readOnlyHint).toBe(!WRITE_TOOLS.includes(tool.name));
      if (a.readOnlyHint) expect(a.destructiveHint).toBe(false);
    }
  });

  it("marks deletes and cancellations as destructive", async () => {
    const tools = await listTools(false);
    for (const name of ["ion_delete_cart", "ion_delete_cart_item", "ion_delete_report", "ion_cancel_order"]) {
      expect(tools.find(t => t.name === name)?.annotations?.destructiveHint).toBe(true);
    }
  });

  it("offers account_id on every account-scoped tool, never as required", async () => {
    for (const tool of await listTools(false)) {
      const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
      if ("account_id" in props) expect(tool.inputSchema.required ?? []).not.toContain("account_id");
    }
  });

  it("warns the model before placing real orders", async () => {
    const tools = await listTools(false);
    expect(tools.find(t => t.name === "ion_create_order")?.description).toContain("REAL, BILLABLE ORDER");
  });
});
