import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ionRequest, resolveAccountId, seg } from "../ion/client.js";
import { accountIdArg, defineTool, READ, UPDATE } from "./common.js";

export function registerCatalogTools(server: McpServer): void {
  defineTool(
    server,
    "ion_list_products",
    {
      title: "List Products",
      description: `Search the StreamOne Ion product catalog, one page at a time.

Returns { products: [...], nextPageToken, categories, verticals, charges }. Pass nextPageToken back as page_token for the next page.
Each product contains SKUs and plans; their IDs feed ion_get_product, ion_create_order and cart tools.

Examples:
  - "Find Microsoft 365 Business Premium" -> { name: "Microsoft 365 Business Premium" }
  - "Look up part number CFQ7TTC0LCHC" -> { mfg_part_number: "CFQ7TTC0LCHC" }`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        page_size: z.number().int().min(1).max(200).default(20).describe("Products per page (products are large; keep this small)"),
        page_token: z.string().optional().describe("nextPageToken from a previous call"),
        language: z.string().optional().describe("Language code for product text, e.g. 'en'"),
        name: z.string().optional().describe("Filter by product name"),
        sku_id: z.string().optional().describe("Filter by SKU ID"),
        sku_display_name: z.string().optional().describe("Filter by SKU display name"),
        sku_external_id: z.string().optional().describe("Filter by SKU external (vendor) ID"),
        addon_id: z.string().optional().describe("Filter by add-on ID"),
        addon_display_name: z.string().optional().describe("Filter by add-on display name"),
        addon_external_id: z.string().optional().describe("Filter by add-on external ID"),
        cloud_provider_id: z.number().int().optional().describe("Filter by cloud provider ID"),
        mfg_part_number: z.string().optional().describe("Filter by manufacturer part number")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/products`,
        query: {
          pageSize: a.page_size,
          pageToken: a.page_token,
          language: a.language,
          "filter.name": a.name,
          "filter.skuId": a.sku_id,
          "filter.skuDisplayName": a.sku_display_name,
          "filter.skuExternalId": a.sku_external_id,
          "filter.addonId": a.addon_id,
          "filter.addonDisplayName": a.addon_display_name,
          "filter.addonExternalId": a.addon_external_id,
          "filter.cloudProviderId": a.cloud_provider_id,
          "filter.mfgPartNumber": a.mfg_part_number
        },
        signal
      })
  );

  defineTool(
    server,
    "ion_get_product",
    {
      title: "Get Product",
      description: `Get one catalog product with its SKUs, plans and (optionally) pricing. Use the exclude_* flags to keep the response small when you only need part of it.
Set price_book_customer_id to see the price for a specific customer's price book.`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        product_id: z.string().min(1).describe("Product ID (from ion_list_products)"),
        language: z.string().optional(),
        price_book_customer_id: z.number().int().optional().describe("Customer ID whose price book to price against"),
        product_version: z.string().optional(),
        exclude_pricing: z.boolean().optional(),
        exclude_marketing: z.boolean().default(true).describe("Skip marketing copy (default true)"),
        exclude_definition: z.boolean().optional(),
        exclude_version_history: z.boolean().default(true).describe("Skip version history (default true)"),
        exclude_deployment: z.boolean().optional(),
        client_role: z.enum(["CUSTOMER", "OWNER"]).optional().describe("CUSTOMER (default): published version with price-book prices. OWNER: product-designer view.")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/products/${seg(a.product_id)}`,
        query: {
          language: a.language,
          priceBookCustomerId: a.price_book_customer_id,
          productVersion: a.product_version,
          "excludeFilter.excludePricing": a.exclude_pricing,
          "excludeFilter.excludeMarketing": a.exclude_marketing,
          "excludeFilter.excludeDefinition": a.exclude_definition,
          "excludeFilter.excludeVersionHistory": a.exclude_version_history,
          "excludeFilter.excludeDeployment": a.exclude_deployment,
          clientRole: a.client_role
        },
        signal
      })
  );

  for (const [name, title, segment] of [
    ["ion_list_product_categories", "List Product Categories", "categories"],
    ["ion_list_product_verticals", "List Product Verticals", "verticals"],
    ["ion_list_product_charges", "List Product Charge Types", "charges"]
  ] as const) {
    defineTool(
      server,
      name,
      {
        title,
        description: `${title} available in the StreamOne Ion catalog for this account.`,
        inputSchema: z.strictObject({ account_id: accountIdArg }),
        annotations: READ
      },
      async (a, signal) => ionRequest({ path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/products/${segment}`, signal })
    );
  }

  defineTool(
    server,
    "ion_get_product_pricing",
    {
      title: "Get Product Pricing",
      description: `Look up pricing for products by their external (vendor) IDs, grouped by provider. Read-only despite using POST.

Example: { products: [{ provider: "Microsoft", external_products: ["CFQ7TTC0LCHC:0002"] }], price_book_customer_id: 1234 }`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        products: z
          .array(
            z.object({
              provider: z.string().min(1).describe("Provider name"),
              external_products: z.array(z.string().min(1)).min(1).describe("External product IDs")
            })
          )
          .min(1),
        price_book_customer_id: z.number().int().optional().describe("Customer ID whose price book to price against")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/products:pricing`,
        body: {
          externalProductWithProvider: a.products.map(p => ({ provider: p.provider, externalProducts: p.external_products })),
          priceBookCustomerId: a.price_book_customer_id
        },
        signal
      })
  );

  defineTool(
    server,
    "ion_set_product_enabled",
    {
      title: "Enable or Disable Product",
      description: "Enable or disable a product in the reseller's catalog (controls whether it can be sold). Confirm with the user before disabling.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        product_id: z.string().min(1).describe("Product ID"),
        enabled: z.boolean().describe("true to enable, false to disable")
      }),
      annotations: UPDATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/products/${seg(a.product_id)}:${a.enabled ? "enable" : "disable"}`,
        body: {},
        signal
      })
  );

  defineTool(
    server,
    "ion_list_product_programs",
    {
      title: "List Product Programs",
      description: "List partner programs attached to products. Optionally filter to one product (product_name is the product ID).",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        product_name: z.string().optional().describe("Product ID to filter on")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/products_programs`,
        query: { productName: a.product_name },
        signal
      })
  );

  defineTool(
    server,
    "ion_update_product_programs",
    {
      title: "Update Product Programs",
      description: "Set the partner program for a product (batch update). Confirm with the user before calling.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        product_id: z.string().min(1).describe("Product ID"),
        program_name: z.string().min(1),
        partner_name: z.string().optional()
      }),
      annotations: UPDATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "PUT",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/products_programs/${seg(a.product_id)}:batchUpdate`,
        body: { product_programs: { programName: a.program_name, partnerName: a.partner_name } },
        signal
      })
  );

  // ---- Provisioning templates ----

  defineTool(
    server,
    "ion_list_provision_templates",
    {
      title: "List Provisioning Templates",
      description: `List provisioning template references for a vendor (optionally by provider and action). Templates describe the attributes (name/value pairs) you must supply when ordering or checking out, e.g. domain, tenant ID, terms acceptance.
Follow up with ion_get_provision_template to see a template's fields.`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        vendor: z.enum(["MICROSOFT", "GOOGLE", "IBM", "SOPHOS"]).describe("Vendor"),
        provider: z.string().optional().describe("Provider identifier"),
        action: z.enum(["CREATE", "UPDATE"]).optional().describe("Provisioning action")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/provisionTemplates`,
        query: { vendor: a.vendor, provider: a.provider, action: a.action },
        signal
      })
  );

  defineTool(
    server,
    "ion_get_provision_template",
    {
      title: "Get Provisioning Template",
      description: "Get the fields required to provision a product (by template ID, e.g. 'provisioningTemplate01'). Use these field names as order/checkout attributes.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        template_id: z.string().min(1).describe("Template ID")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/provisionTemplates/${seg(a.template_id)}`,
        signal
      })
  );
}
