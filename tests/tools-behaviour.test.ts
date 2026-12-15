// Tool-level behaviour beyond request mapping: pagination hints, CSV handling, size limits,
// input validation and how upstream errors reach the client.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { config } from "../src/config.js";
import { installFakeIon, json, text, type FakeIon } from "./helpers/fake-ion.js";
import { connectClient, resultJson, resultText } from "./helpers/mcp.js";

let ion: FakeIon;
let session: Awaited<ReturnType<typeof connectClient>>;
const originalLimit = config.characterLimit;

beforeAll(async () => {
  ion = installFakeIon();
  session = await connectClient();
});
afterAll(async () => {
  await session.close();
  ion.restore();
});
beforeEach(() => {
  ion.calls.length = 0;
  ion.setHandler(() => json({ ok: true }));
});
afterEach(() => {
  config.characterLimit = originalLimit;
});

const call = (name: string, args: Record<string, unknown> = {}) => session.client.callTool({ name, arguments: args });

describe("ion_list_subscriptions pagination", () => {
  it("adds has_more and next_offset when more items remain", async () => {
    ion.setHandler(() => json({ totalCount: "120", items: new Array(50).fill({ id: "s" }) }));
    const data = resultJson(await call("ion_list_subscriptions", { offset: 50 })) as Record<string, unknown>;
    expect(data).toMatchObject({ totalCount: "120", offset: 50, has_more: true, next_offset: 100 });
  });

  it("reports the last page without next_offset", async () => {
    ion.setHandler(() => json({ totalCount: 60, items: new Array(10).fill({ id: "s" }) }));
    const data = resultJson(await call("ion_list_subscriptions", { offset: 50 })) as Record<string, unknown>;
    expect(data).toMatchObject({ offset: 50, has_more: false });
    expect(data).not.toHaveProperty("next_offset");
  });

  it("copes with an empty body", async () => {
    ion.setHandler(() => new Response(null, { status: 200 }));
    expect(resultText(await call("ion_list_subscriptions"))).toBe("null");
  });
});

describe("ion_get_report_csv", () => {
  const csv = ["id,name,total", "1,Contoso,10", "2,Fabrikam,20", "3,Northwind,30", ""].join("\r\n");

  it("returns the CSV with a row count", async () => {
    ion.setHandler(() => text(csv, 200, "text/csv"));
    expect(resultText(await call("ion_get_report_csv", { report_id: "9" }))).toBe(
      "id,name,total\n1,Contoso,10\n2,Fabrikam,20\n3,Northwind,30\n\n[3 data rows]"
    );
  });

  it("limits rows to max_rows and says how to see more", async () => {
    ion.setHandler(() => text(csv, 200, "text/csv"));
    const out = resultText(await call("ion_get_report_csv", { report_id: "9", max_rows: 2 }));
    expect(out).toBe(
      "id,name,total\n1,Contoso,10\n2,Fabrikam,20\n\n[Showing 2 of 3 data rows. Narrow the report (date range / column filters) or raise max_rows to see more.]"
    );
  });

  it("unwraps CSV that arrives inside a JSON envelope", async () => {
    ion.setHandler(() => json({ fileName: "r.csv", data: "a,b\n1,2" }));
    expect(resultText(await call("ion_get_report_csv", { report_id: "9" }))).toBe("a,b\n1,2\n\n[1 data rows]");
  });

  it("halves the rows until the CSV fits CHARACTER_LIMIT", async () => {
    config.characterLimit = 200;
    const rows = Array.from({ length: 100 }, (_, i) => `${i},customer-${i},${i * 10}`);
    ion.setHandler(() => text(["id,name,total", ...rows].join("\n"), 200, "text/csv"));
    const out = resultText(await call("ion_get_report_csv", { report_id: "9" }));
    const [body, note] = out.split("\n\n");
    expect(body.length).toBeLessThanOrEqual(200);
    expect(body.startsWith("id,name,total\n0,customer-0,0")).toBe(true);
    expect(note).toMatch(/^\[Showing \d+ of 100 data rows\./);
  });

  it("returns non-CSV data as JSON", async () => {
    ion.setHandler(() => json({ status: 1 }));
    expect(resultJson(await call("ion_get_report_csv", { report_id: "9" }))).toEqual({ status: 1 });
  });
});

describe("large responses", () => {
  it("are trimmed to CHARACTER_LIMIT by dropping list items", async () => {
    config.characterLimit = 1000;
    ion.setHandler(() =>
      json({ customers: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `Customer ${i}` })), nextPageToken: "next" })
    );
    const out = resultText(await call("ion_list_customers"));
    expect(out.length).toBeLessThanOrEqual(1000);
    const data = JSON.parse(out) as { _truncated: string; data: { nextPageToken: string } };
    expect(data._truncated).toContain('of 200 items in "customers"');
    expect(data.data.nextPageToken).toBe("next");
  });
});

describe("input validation", () => {
  it.each([
    ["non-numeric customer_id", "ion_get_customer", { customer_id: "abc" }, /must be numeric/],
    ["unknown argument", "ion_get_customer", { customer_id: 1, cusomer: 2 }, /Unrecognized key/],
    ["page_size above the cap", "ion_list_customers", { page_size: 501 }, /page_size/],
    ["bad enum value", "ion_list_orders", { status: "DONE" }, /status/],
    ["empty order", "ion_create_order", { customer_id: 1, items: [] }, /items/],
    ["missing required field", "ion_create_customer", { customer_organization: "X" }, /customer_address/],
    ["negative quantity", "ion_add_cart_item", { customer_id: 1, cart_id: "c", plan_name: "p", quantity: 0 }, /quantity/]
  ])("rejects %s before calling Ion", async (_name, tool, args, message) => {
    const result = await call(tool, args);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/Input validation error/);
    expect(resultText(result)).toMatch(message);
    expect(ion.apiCalls()).toHaveLength(0);
  });
});

describe("errors reach the client as tool errors", () => {
  it("maps upstream HTTP errors to actionable messages", async () => {
    ion.setHandler(() => json({ message: "Customer 99 does not exist" }, 404));
    const result = await call("ion_get_customer", { customer_id: 99 });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe(
      "Not found (HTTP 404). Check the IDs; list tools (e.g. ion_list_customers, ion_list_orders) return valid ones. Upstream said: Customer 99 does not exist"
    );
  });

  it("explains a missing default account", async () => {
    const original = config.ionAccountId;
    config.ionAccountId = undefined;
    try {
      const result = await call("ion_list_customers");
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("No account_id given and ION_ACCOUNT_ID is not set");
      expect(ion.apiCalls()).toHaveLength(0);
    } finally {
      config.ionAccountId = original;
    }
  });
});
