import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ionRequest, resolveAccountId, seg } from "../ion/client.js";
import { accountIdArg, CREATE, customerIdArg, defineTool, jsonObject, numericId, READ, UPDATE } from "./common.js";

const customerAddress = z
  .object({
    street: z.string().min(1),
    suite: z.string().optional(),
    city: z.string().min(1),
    state: z.string().min(1).describe("Short state/region code, e.g. 'VA'"),
    zip: z.string().min(1),
    country: z.string().min(2).describe("Short country code, e.g. 'US', 'GB'")
  })
  .describe("Customer address");

const customerBody = {
  customer_organization: z.string().min(1).describe("Customer / organisation name"),
  customer_address: customerAddress,
  customer_name: z.string().min(1).describe("Primary contact name (first and last)"),
  customer_email: z.string().min(3).describe("Primary contact email"),
  customer_title: z.string().optional().describe("Primary contact title"),
  customer_phone: z.string().optional().describe("Primary contact phone"),
  language_code: z.string().min(2).describe("Preferred language code, e.g. 'en'")
};

type CustomerArgs = {
  customer_organization: string;
  customer_address: z.infer<typeof customerAddress>;
  customer_name: string;
  customer_email: string;
  customer_title?: string;
  customer_phone?: string;
  language_code: string;
};

const toCustomerRequest = (a: CustomerArgs) => ({
  customerOrganization: a.customer_organization,
  customerAddress: a.customer_address,
  customerName: a.customer_name,
  customerEmail: a.customer_email,
  customerTitle: a.customer_title,
  customerPhone: a.customer_phone,
  languageCode: a.language_code
});

export function registerCustomerTools(server: McpServer): void {
  defineTool(
    server,
    "ion_list_customers",
    {
      title: "List Customers",
      description: `List end customers under the reseller account, one page at a time.

Returns { customers: [...], nextPageToken }. When nextPageToken is non-empty, call again with page_token set to it for the next page.
Filters are exact-match on the Ion side; to find a customer by name try customer_name, or list and scan.

Examples:
  - "Show my customers" -> {}
  - "Find the customer with email it@contoso.com" -> { customer_email: "it@contoso.com" }`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        page_size: z.number().int().min(1).max(500).default(50).describe("Customers per page"),
        page_token: z.string().optional().describe("nextPageToken from a previous call"),
        customer_email: z.string().optional().describe("Filter by primary contact email"),
        customer_name: z.string().optional().describe("Filter by primary contact name"),
        customer_status: z.enum(["ACTIVE", "INACTIVE"]).optional().describe("Filter by status"),
        language_code: z.string().optional().describe("Filter by language code")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers`,
        query: {
          pageSize: a.page_size,
          pageToken: a.page_token,
          "filter.customerEmail": a.customer_email,
          "filter.customerName": a.customer_name,
          "filter.customerStatus": a.customer_status,
          "filter.languageCode": a.language_code
        },
        signal
      })
  );

  defineTool(
    server,
    "ion_get_customer",
    {
      title: "Get Customer",
      description: "Get full details of one end customer (contact, address, status, custom fields). Use ion_list_customers to find the customer_id.",
      inputSchema: z.strictObject({ account_id: accountIdArg, customer_id: customerIdArg }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({ path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}`, signal })
  );

  defineTool(
    server,
    "ion_create_customer",
    {
      title: "Create Customer",
      description: `Create a new end customer under the reseller account. Ion also creates a default user for the customer and returns its details (including a generated password) in the response — treat that as sensitive.

Confirm the details with the user before calling.`,
      inputSchema: z.strictObject({ account_id: accountIdArg, ...customerBody }),
      annotations: CREATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers`,
        body: toCustomerRequest(a),
        signal
      })
  );

  defineTool(
    server,
    "ion_update_customer",
    {
      title: "Update Customer",
      description: `Replace an end customer's details. All required fields must be sent (it's a full update), so call ion_get_customer first and change only what the user asked for.`,
      inputSchema: z.strictObject({ account_id: accountIdArg, customer_id: customerIdArg, ...customerBody }),
      annotations: UPDATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "PUT",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}`,
        body: toCustomerRequest(a),
        signal
      })
  );

  defineTool(
    server,
    "ion_get_customer_cloud_profiles",
    {
      title: "Get Customer Cloud Profiles",
      description: `Get a customer's cloud provider profiles (e.g. Microsoft tenant / terms-and-conditions acceptance status). Optionally filter to one provider_id.
Note: full profile details require "Enable provider in customer portal" to be on for that provider in the Ion portal.`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: customerIdArg,
        provider_id: numericId("Cloud provider ID in Ion").optional(),
        enabled_only: z.boolean().optional().describe("Only return enabled providers")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}/cloudProfiles`,
        query: { providerId: a.provider_id, enabledOnly: a.enabled_only },
        signal
      })
  );

  // ---- Customer cloud providers (tenants) ----

  defineTool(
    server,
    "ion_get_customer_cloud_provider",
    {
      title: "Get Customer Cloud Provider",
      description: "Fetch the customer's tenant information from a cloud provider (e.g. their Microsoft tenant) as linked in Ion.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: customerIdArg,
        provider_id: numericId("Cloud provider ID in Ion")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}/cloudProviders/${seg(a.provider_id)}`,
        signal
      })
  );

  defineTool(
    server,
    "ion_link_customer_cloud_provider",
    {
      title: "Link Customer Cloud Provider",
      description: `Map an EXISTING provider tenant (e.g. a Microsoft tenant the customer already has) to this Ion customer. Confirm with the user before calling.`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: customerIdArg,
        provider_id: numericId("Cloud provider ID in Ion"),
        tenant_name: z.string().min(1).describe("Tenant name / domain as known to the provider"),
        tenant_id: z.string().min(1).describe("Provider-generated tenant/customer ID (e.g. Microsoft tenant GUID)")
      }),
      annotations: CREATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}/cloudProviders/${seg(a.provider_id)}:link`,
        body: { name: a.tenant_name, id: a.tenant_id },
        signal
      })
  );

  defineTool(
    server,
    "ion_provision_customer_cloud_provider",
    {
      title: "Provision Customer Cloud Provider Tenant",
      description: `Create a NEW tenant for the customer at the cloud provider (e.g. a new Microsoft tenant) and return its details. This creates a real tenant: confirm with the user first.

azure_customer_details shape:
  { companyProfile: { domain, organizationRegistrationNumber? },
    billingProfile: { email, companyName, defaultAddress: { ...address fields } },
    organizationRegistrationNumber? }`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: customerIdArg,
        provider_id: numericId("Cloud provider ID in Ion"),
        azure_customer_details: jsonObject.optional().describe("Microsoft customer details (see description)")
      }),
      annotations: CREATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}/cloudProviders/${seg(a.provider_id)}:provision`,
        body: { customerId: String(a.customer_id), azureCustomerDetails: a.azure_customer_details },
        signal
      })
  );
}
