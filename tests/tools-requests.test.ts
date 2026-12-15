// Every tool, called through an MCP client, sends the expected request to StreamOne Ion:
// method, path (account defaulting, ID encoding), query parameters and snake_case -> camelCase body.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { installFakeIon, type FakeIon } from "./helpers/fake-ion.js";
import { connectClient, resultText } from "./helpers/mcp.js";

let ion: FakeIon;
let session: Awaited<ReturnType<typeof connectClient>>;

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
});

interface Case {
  tool: string;
  args: Record<string, unknown>;
  method: string;
  path: string;
  query?: Record<string, string>;
  body?: unknown;
}

const A = "/api/v3/accounts/555";

const address = { street: "1 Main St", city: "Reston", state: "VA", zip: "20190", country: "US" };
const customer = {
  customer_organization: "Contoso",
  customer_address: address,
  customer_name: "Jo Bloggs",
  customer_email: "jo@contoso.com",
  language_code: "en"
};
const customerBody = {
  customerOrganization: "Contoso",
  customerAddress: address,
  customerName: "Jo Bloggs",
  customerEmail: "jo@contoso.com",
  languageCode: "en"
};

const cases: Case[] = [
  // ---- customers ----
  { tool: "ion_list_customers", args: {}, method: "GET", path: `${A}/customers`, query: { pageSize: "50" } },
  {
    tool: "ion_list_customers",
    args: { account_id: 777, page_size: 10, page_token: "p2", customer_email: "it@contoso.com", customer_status: "ACTIVE" },
    method: "GET",
    path: "/api/v3/accounts/777/customers",
    query: { pageSize: "10", pageToken: "p2", "filter.customerEmail": "it@contoso.com", "filter.customerStatus": "ACTIVE" }
  },
  { tool: "ion_get_customer", args: { customer_id: "42" }, method: "GET", path: `${A}/customers/42` },
  { tool: "ion_create_customer", args: customer, method: "POST", path: `${A}/customers`, body: customerBody },
  {
    tool: "ion_update_customer",
    args: { ...customer, customer_id: 42, customer_phone: "555-0100" },
    method: "PUT",
    path: `${A}/customers/42`,
    body: { ...customerBody, customerPhone: "555-0100" }
  },
  {
    tool: "ion_get_customer_cloud_profiles",
    args: { customer_id: 42, provider_id: 3, enabled_only: true },
    method: "GET",
    path: `${A}/customers/42/cloudProfiles`,
    query: { providerId: "3", enabledOnly: "true" }
  },
  { tool: "ion_get_customer_cloud_provider", args: { customer_id: 42, provider_id: 3 }, method: "GET", path: `${A}/customers/42/cloudProviders/3` },
  {
    tool: "ion_link_customer_cloud_provider",
    args: { customer_id: 42, provider_id: 3, tenant_name: "contoso.onmicrosoft.com", tenant_id: "guid-1" },
    method: "POST",
    path: `${A}/customers/42/cloudProviders/3:link`,
    body: { name: "contoso.onmicrosoft.com", id: "guid-1" }
  },
  {
    tool: "ion_provision_customer_cloud_provider",
    args: { customer_id: 42, provider_id: 3, azure_customer_details: { companyProfile: { domain: "contoso" } } },
    method: "POST",
    path: `${A}/customers/42/cloudProviders/3:provision`,
    body: { customerId: "42", azureCustomerDetails: { companyProfile: { domain: "contoso" } } }
  },

  // ---- catalog ----
  { tool: "ion_list_products", args: {}, method: "GET", path: `${A}/products`, query: { pageSize: "20" } },
  {
    tool: "ion_list_products",
    args: { name: "Microsoft 365", cloud_provider_id: 1, mfg_part_number: "MPN-1" },
    method: "GET",
    path: `${A}/products`,
    query: { pageSize: "20", "filter.name": "Microsoft 365", "filter.cloudProviderId": "1", "filter.mfgPartNumber": "MPN-1" }
  },
  {
    tool: "ion_get_product",
    args: { product_id: "prod/1", price_book_customer_id: 42, client_role: "OWNER" },
    method: "GET",
    path: `${A}/products/prod%2F1`,
    query: {
      priceBookCustomerId: "42",
      clientRole: "OWNER",
      "excludeFilter.excludeMarketing": "true",
      "excludeFilter.excludeVersionHistory": "true"
    }
  },
  { tool: "ion_list_product_categories", args: {}, method: "GET", path: `${A}/products/categories` },
  { tool: "ion_list_product_verticals", args: {}, method: "GET", path: `${A}/products/verticals` },
  { tool: "ion_list_product_charges", args: {}, method: "GET", path: `${A}/products/charges` },
  {
    tool: "ion_get_product_pricing",
    args: { products: [{ provider: "Microsoft", external_products: ["CFQ7TTC0LCHC:0002"] }], price_book_customer_id: 42 },
    method: "POST",
    path: `${A}/products:pricing`,
    body: { externalProductWithProvider: [{ provider: "Microsoft", externalProducts: ["CFQ7TTC0LCHC:0002"] }], priceBookCustomerId: 42 }
  },
  { tool: "ion_set_product_enabled", args: { product_id: "p1", enabled: true }, method: "POST", path: `${A}/products/p1:enable`, body: {} },
  { tool: "ion_set_product_enabled", args: { product_id: "p1", enabled: false }, method: "POST", path: `${A}/products/p1:disable`, body: {} },
  { tool: "ion_list_product_programs", args: { product_name: "p1" }, method: "GET", path: `${A}/products_programs`, query: { productName: "p1" } },
  {
    tool: "ion_update_product_programs",
    args: { product_id: "p1", program_name: "CSP", partner_name: "Acme" },
    method: "PUT",
    path: `${A}/products_programs/p1:batchUpdate`,
    body: { product_programs: { programName: "CSP", partnerName: "Acme" } }
  },
  {
    tool: "ion_list_provision_templates",
    args: { vendor: "MICROSOFT", action: "CREATE" },
    method: "GET",
    path: `${A}/provisionTemplates`,
    query: { vendor: "MICROSOFT", action: "CREATE" }
  },
  { tool: "ion_get_provision_template", args: { template_id: "t1" }, method: "GET", path: `${A}/provisionTemplates/t1` },

  // ---- subscriptions & orders ----
  {
    tool: "ion_list_subscriptions",
    args: { customer_id: 42, status: "ACTIVE", end_date_relative: "QUARTER_TO_DATE", sort_order: "DESC" },
    method: "GET",
    path: `${A}/subscriptions`,
    query: {
      customerId: "42",
      subscriptionStatus: "ACTIVE",
      "endDateRange.relativeDateRange": "QUARTER_TO_DATE",
      "pagination.sortOrder": "DESC",
      "pagination.limit": "50",
      "pagination.offset": "0"
    }
  },
  {
    tool: "ion_get_subscription",
    args: { customer_id: 42, subscription_id: "sub 1", refresh: true },
    method: "GET",
    path: `${A}/customers/42/subscriptions/sub%201`,
    query: { refresh: "true" }
  },
  { tool: "ion_list_orders", args: {}, method: "GET", path: `${A}/orders`, query: { pageSize: "25" } },
  {
    tool: "ion_list_orders",
    args: { status: "ERROR", customer_ids: "1,2", exclude_sub_accounts: true, sort_by: "createTime" },
    method: "GET",
    path: `${A}/orders`,
    query: {
      pageSize: "25",
      status: "ERROR",
      "filter.customerIdList": "1,2",
      "filter.excludeSubAccounts": "true",
      sortBy: "createTime"
    }
  },
  {
    tool: "ion_list_orders",
    args: { customer_id: 42, status: "NEW", page_token: "n2" },
    method: "GET",
    path: `${A}/customers/42/orders`,
    query: { pageSize: "25", pageToken: "n2", status: "NEW" }
  },
  { tool: "ion_get_order", args: { customer_id: 42, order_id: "o-1" }, method: "GET", path: `${A}/customers/42/orders/o-1` },
  {
    tool: "ion_create_order",
    args: {
      customer_id: 42,
      reference_id: "ref-1",
      items: [
        {
          action: "CREATE",
          product_id: "p1",
          sku_id: "s1",
          plan_id: "pl1",
          quantity: 5,
          end_customer_po: "PO-9",
          attributes: [{ name: "domain", value: "contoso.com" }],
          add_ons: [{ id: "a", add_on_id: "ao1", plan_id: "pl2", action: "CREATE", quantity: 1 }]
        },
        { action: "UPDATE", product_id: "p1", sku_id: "s1", plan_id: "pl1", quantity: 7, resource_id: "res-1" }
      ]
    },
    method: "POST",
    path: `${A}/customers/42/orders`,
    body: {
      referenceId: "ref-1",
      orderItems: [
        {
          action: "CREATE",
          productId: "p1",
          skuId: "s1",
          planId: "pl1",
          quantity: 5,
          endCustomerPO: "PO-9",
          attributes: [{ name: "domain", value: "contoso.com" }],
          addOns: [{ id: "a", addOnId: "ao1", planId: "pl2", action: "CREATE", quantity: 1 }]
        },
        { action: "UPDATE", productId: "p1", skuId: "s1", planId: "pl1", quantity: 7, resourceId: "res-1", attributes: [] }
      ]
    }
  },
  { tool: "ion_cancel_order", args: { customer_id: 42, order_id: "o-1" }, method: "POST", path: `${A}/customers/42/orders/o-1:cancel`, body: {} },

  // ---- carts (customer-scoped, no account in the path) ----
  {
    tool: "ion_list_carts",
    args: { customer_id: 42 },
    method: "GET",
    path: "/api/v3/customers/42/carts",
    query: { status: "OPEN", "pagination.limit": "50", "pagination.offset": "0" }
  },
  { tool: "ion_get_cart", args: { customer_id: 42, cart_id: "c1" }, method: "GET", path: "/api/v3/customers/42/carts/c1" },
  {
    tool: "ion_create_cart",
    args: { customer_id: 42, display_name: "Q3", currency_code: "GBP", payment: { payment_type: "OFFLINE" } },
    method: "POST",
    path: "/api/v3/customers/42/carts",
    body: { cartDisplayName: "Q3", status: "OPEN", currencyCode: "GBP", payment: { paymentType: "OFFLINE" } }
  },
  {
    tool: "ion_update_cart",
    args: { customer_id: 42, cart_id: "c1", status: "SAVED_FOR_LATER" },
    method: "PUT",
    path: "/api/v3/customers/42/carts/c1",
    body: { status: "SAVED_FOR_LATER" }
  },
  { tool: "ion_delete_cart", args: { customer_id: 42, cart_id: "c1" }, method: "DELETE", path: "/api/v3/customers/42/carts/c1" },
  {
    tool: "ion_checkout_cart",
    args: { customer_id: 42, cart_id: "c1", total_calculated_value: 100, provision_data: [{ cart_item_id: 7, attributes: [{ name: "n", value: "v" }] }] },
    method: "POST",
    path: "/api/v3/customers/42/carts/c1:checkout",
    body: { totalCalculatedValue: 100, provisionData: [{ cartItemId: 7, attributes: [{ name: "n", value: "v" }] }] }
  },
  { tool: "ion_list_cart_items", args: { customer_id: 42, cart_id: "c1" }, method: "GET", path: "/api/v3/customers/42/carts/c1/cartItems" },
  { tool: "ion_get_cart_item", args: { customer_id: 42, cart_id: "c1", cart_item_id: "i1" }, method: "GET", path: "/api/v3/customers/42/carts/c1/cartItems/i1" },
  {
    tool: "ion_add_cart_item",
    args: { customer_id: 42, cart_id: "c1", plan_name: "products/p1/skus/s1/plans/pl1", quantity: 3, add_on: { plan_id: "ap", display_name: "Extra" } },
    method: "POST",
    path: "/api/v3/customers/42/carts/c1/cartItems",
    body: { planName: "products/p1/skus/s1/plans/pl1", quantity: 3, addOns: { planId: "ap", displayName: "Extra" } }
  },
  {
    tool: "ion_update_cart_item",
    args: { customer_id: 42, cart_id: "c1", cart_item_id: "i1", plan_name: "plan", quantity: 4 },
    method: "PUT",
    path: "/api/v3/customers/42/carts/c1/cartItems/i1",
    body: { planName: "plan", quantity: 4 }
  },
  { tool: "ion_delete_cart_item", args: { customer_id: 42, cart_id: "c1", cart_item_id: "i1" }, method: "DELETE", path: "/api/v3/customers/42/carts/c1/cartItems/i1" },

  // ---- reports ----
  { tool: "ion_list_reports", args: { module: "INVOICE_REPORTS_MODULE" }, method: "GET", path: `${A}/reports`, query: { module: "INVOICE_REPORTS_MODULE" } },
  {
    tool: "ion_get_report_metadata",
    args: { report_id: "9", include_metadata: true },
    method: "GET",
    path: `${A}/reports/9`,
    query: { includeMetadata: "true" }
  },
  { tool: "ion_get_report", args: { report_id: 9 }, method: "POST", path: `${A}/reports/9/report`, body: { reportId: "9" } },
  {
    tool: "ion_get_report",
    args: { report_id: "9", details: true, report: { reportId: "9", specs: { rowsLimit: 10 } } },
    method: "POST",
    path: `${A}/reports/9/details`,
    body: { reportId: "9", specs: { rowsLimit: 10 } }
  },
  { tool: "ion_get_report_data", args: { report_id: "9" }, method: "POST", path: `${A}/reports/9/data`, body: { reportId: "9" } },
  { tool: "ion_get_report_csv", args: { report_id: "9" }, method: "POST", path: `${A}/reports/9/reportDataCsv`, body: { reportId: "9" } },
  { tool: "ion_save_report", args: { report_id: "9", report: { name: "Mine" } }, method: "POST", path: `${A}/reports/9`, body: { name: "Mine" } },
  { tool: "ion_delete_report", args: { report_id: "9" }, method: "DELETE", path: `${A}/reports/9` },
  {
    tool: "ion_refresh_report_cache",
    args: { provider_id: 3, report_id: "9", billing_period_start: "2026-11-01T00:00:00Z" },
    method: "GET",
    path: `${A}/providers/3/refreshCacheEnhanced`,
    query: { reportId: "9", billingPeriodStart: "2026-11-01T00:00:00Z" }
  }
];

describe("tool -> Ion request mapping", () => {
  it.each(cases.map(c => [`${c.tool} ${JSON.stringify(c.args).slice(0, 60)}`, c] as const))("%s", async (_label, c) => {
    const result = await session.client.callTool({ name: c.tool, arguments: c.args });
    expect(result.isError).toBeFalsy();

    const calls = ion.apiCalls();
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.method).toBe(c.method);
    expect(call.path).toBe(c.path);
    expect(call.query).toEqual(c.query ?? {});
    if (c.body === undefined) expect(call.body).toBe("");
    else expect(call.json).toEqual(c.body);
  });

  it("covers every registered tool", async () => {
    const { tools } = await session.client.listTools();
    const tested = new Set(cases.map(c => c.tool).concat("ion_check_connection"));
    expect(tools.map(t => t.name).filter(name => !tested.has(name))).toEqual([]);
  });
});

describe("ion_check_connection", () => {
  it("validates the access token with Ion and reports server settings", async () => {
    const result = await session.client.callTool({ name: "ion_check_connection", arguments: {} });
    const data = JSON.parse(resultText(result)) as Record<string, unknown>;
    expect(data).toMatchObject({
      ok: true,
      baseUrl: "https://ion.test",
      defaultAccountId: "555",
      readOnly: false,
      token: { configured: true, accessTokenValid: true },
      validation: { valid: true }
    });
    const validate = ion.calls.find(c => c.path === "/oauth/validateAccess");
    expect(validate?.method).toBe("POST");
    expect(new URLSearchParams(validate?.body).get("access_token")).toMatch(/^access-\d+$/);
    expect(resultText(result)).not.toMatch(/access-\d+/);
  });
});
