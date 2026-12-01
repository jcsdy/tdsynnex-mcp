import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ionRequest, resolveAccountId, seg } from "../ion/client.js";
import { accountIdArg, CREATE, customerIdArg, defineTool, DELETE, nameValueList, numericId, READ } from "./common.js";

const relativeRange = z.enum([
  "TODAY",
  "WEEK_TO_DATE",
  "LAST_WEEK",
  "MONTH_TO_DATE",
  "LAST_MONTH",
  "TWO_MONTHS_AGO",
  "LATEST_MONTH",
  "QUARTER_TO_DATE",
  "LAST_QUARTER",
  "YEAR_TO_DATE",
  "LAST_YEAR"
]);

const subscriptionStatus = z.enum([
  "ACCEPTED", "ACTIVE", "AVAILABLE", "CANCELLED", "COMPLETE", "CONFIRMED", "DELETED", "DISABLED", "ENABLED",
  "ERROR", "EXPIRED", "FAILED", "INITIATED", "IN_PROGRESS", "PAUSED", "PENDING", "RUNNING", "STOPPED", "SUSPENDED"
]);

const orderStatus = z.enum(["NEW", "CONFIRMED", "ON_HOLD", "COMPLETED", "ERROR", "CANCELED", "IN_PROGRESS"]);

export function registerSubscriptionAndOrderTools(server: McpServer): void {
  // ---- Subscriptions ----

  defineTool(
    server,
    "ion_list_subscriptions",
    {
      title: "List Subscriptions",
      description: `List cloud subscriptions across the reseller account, or for one customer, with offset pagination.

Returns { totalCount, items: [...], paginationResponse }. Each item's "id" is the internal ID for ion_get_subscription.
Date filters take ISO 8601 timestamps; or use a relative range like LAST_MONTH.

Examples:
  - "Active subscriptions for customer 1234" -> { customer_id: 1234, status: "ACTIVE" }
  - "Subscriptions ending this quarter" -> { end_date_relative: "QUARTER_TO_DATE" }
  - "Who has Microsoft 365 E3?" -> { subscription_name: "Microsoft 365 E3" }`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: numericId("Customer ID to filter on").optional(),
        customer_name: z.string().optional().describe("Customer name filter"),
        subscription_id: z.string().optional().describe("Provider's subscription ID"),
        subscription_name: z.string().optional().describe("Subscription product name"),
        status: subscriptionStatus.optional().describe("Subscription status"),
        provider_id: numericId("Cloud provider ID").optional(),
        cloud_provider_name: z.string().optional().describe("Cloud provider name, e.g. 'Microsoft'"),
        reseller_id: z.string().optional().describe("Sub-reseller ID"),
        account_name: z.string().optional(),
        billing_term: z.string().optional().describe("e.g. Monthly, Annual"),
        billing_cycle: z.string().optional().describe("e.g. Monthly, Annual"),
        ccp_product_id: z.string().optional().describe("Ion catalog product ID"),
        provider_product_id: z.string().optional(),
        customer_po: z.string().optional(),
        reseller_po: z.string().optional(),
        resource_type: z.string().optional().describe("e.g. 'AZURE::Subscription', 'GSUITE::Subscription', 'AZURE::CustomerEntitlement'"),
        start_date_relative: relativeRange.optional(),
        start_date_from: z.string().optional().describe("Start date from (ISO 8601)"),
        start_date_to: z.string().optional().describe("Start date to (ISO 8601)"),
        end_date_relative: relativeRange.optional(),
        end_date_from: z.string().optional().describe("End date from (ISO 8601)"),
        end_date_to: z.string().optional().describe("End date to (ISO 8601)"),
        custom_field: z.string().optional().describe("Customer custom field name"),
        custom_field_value: z.string().optional().describe("Customer custom field value"),
        filter: z.string().optional().describe("Free-form Ion pagination.filter expression"),
        sort_by: z.string().optional().describe("Field to sort by"),
        sort_order: z.enum(["ASC", "DESC"]).optional(),
        limit: z.number().int().min(1).max(500).default(50).describe("Items per page"),
        offset: z.number().int().min(0).default(0).describe("Items to skip")
      }),
      annotations: READ
    },
    async (a, signal) => {
      const data = await ionRequest<{ totalCount?: string | number; items?: unknown[] }>({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/subscriptions`,
        query: {
          customerId: a.customer_id,
          customerName: a.customer_name,
          subscriptionId: a.subscription_id,
          subscriptionName: a.subscription_name,
          subscriptionStatus: a.status,
          providerId: a.provider_id,
          cloudProviderName: a.cloud_provider_name,
          resellerId: a.reseller_id,
          accountName: a.account_name,
          billingTerm: a.billing_term,
          billingCycle: a.billing_cycle,
          ccpProductId: a.ccp_product_id,
          providerProductId: a.provider_product_id,
          customerPo: a.customer_po,
          resellerPo: a.reseller_po,
          resourceType: a.resource_type,
          "startDateRange.relativeDateRange": a.start_date_relative,
          "startDateRange.fixedDateRange.startDate": a.start_date_from,
          "startDateRange.fixedDateRange.endDate": a.start_date_to,
          "endDateRange.relativeDateRange": a.end_date_relative,
          "endDateRange.fixedDateRange.startDate": a.end_date_from,
          "endDateRange.fixedDateRange.endDate": a.end_date_to,
          "customField.field": a.custom_field,
          "customField.value": a.custom_field_value,
          "pagination.filter": a.filter,
          "pagination.sortBy": a.sort_by,
          "pagination.sortOrder": a.sort_order,
          "pagination.limit": a.limit,
          "pagination.offset": a.offset
        },
        signal
      });
      const count = Array.isArray(data?.items) ? data.items.length : 0;
      const total = Number(data?.totalCount ?? 0);
      const nextOffset = a.offset + count;
      return data && typeof data === "object"
        ? { ...data, offset: a.offset, has_more: total > nextOffset, ...(total > nextOffset ? { next_offset: nextOffset } : {}) }
        : data;
    }
  );

  defineTool(
    server,
    "ion_get_subscription",
    {
      title: "Get Subscription",
      description: "Get full details of one customer subscription. subscription_id is the internal \"id\" from ion_list_subscriptions (not the provider's subscription ID). Set refresh=true to pull the latest state from the provider.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: customerIdArg,
        subscription_id: z.string().min(1).describe("Internal subscription id from ion_list_subscriptions"),
        refresh: z.boolean().optional().describe("Refresh from the provider before returning")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}/subscriptions/${seg(a.subscription_id)}`,
        query: { refresh: a.refresh },
        signal
      })
  );

  // ---- Orders ----

  defineTool(
    server,
    "ion_list_orders",
    {
      title: "List Orders",
      description: `List orders across the reseller account, or for one customer when customer_id is given. Token pagination: pass nextPageToken back as page_token.

Examples:
  - "Orders in error" -> { status: "ERROR" }
  - "Recent orders for customer 1234" -> { customer_id: 1234 }`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: numericId("Only this customer's orders").optional(),
        status: orderStatus.optional(),
        page_size: z.number().int().min(1).max(200).default(25),
        page_token: z.string().optional().describe("nextPageToken from a previous call"),
        customer_ids: z.string().optional().describe("Comma-separated customer IDs to include (account-wide listing only)"),
        account_ids: z.string().optional().describe("Comma-separated sub-account IDs to include (account-wide listing only)"),
        provider_names: z.string().optional().describe("Comma-separated provider names to include (account-wide listing only)"),
        exclude_sub_accounts: z.boolean().optional().describe("Exclude sub-account orders (account-wide listing only)"),
        sort_by: z.enum(["createTime", "updateTime"]).optional(),
        sort_order: z.enum(["ASC", "DESC"]).optional()
      }),
      annotations: READ
    },
    async (a, signal) => {
      const account = resolveAccountId(a.account_id);
      if (a.customer_id !== undefined) {
        return ionRequest({
          path: `/api/v3/accounts/${account}/customers/${seg(a.customer_id)}/orders`,
          query: { pageSize: a.page_size, pageToken: a.page_token, status: a.status },
          signal
        });
      }
      return ionRequest({
        path: `/api/v3/accounts/${account}/orders`,
        query: {
          pageSize: a.page_size,
          pageToken: a.page_token,
          status: a.status,
          "filter.excludeSubAccounts": a.exclude_sub_accounts,
          "filter.accountIdList": a.account_ids,
          "filter.customerIdList": a.customer_ids,
          "filter.providerNameList": a.provider_names,
          sortBy: a.sort_by,
          sortOrder: a.sort_order
        },
        signal
      });
    }
  );

  defineTool(
    server,
    "ion_get_order",
    {
      title: "Get Order",
      description: "Get one order with its items, status and provisioning results.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: customerIdArg,
        order_id: z.string().min(1).describe("Order ID")
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}/orders/${seg(a.order_id)}`,
        signal
      })
  );

  defineTool(
    server,
    "ion_create_order",
    {
      title: "Create or Update Order",
      description: `Place an order for a customer: buy new subscriptions (action CREATE) or change existing ones such as seat counts (action UPDATE, with resource_id).
THIS PLACES A REAL, BILLABLE ORDER. Always show the user the product, plan, quantity and customer and get explicit confirmation first.

Workflow: ion_list_products / ion_get_product for productId, skuId, planId -> ion_list_provision_templates + ion_get_provision_template for the attributes the vendor needs -> this tool.`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: customerIdArg,
        reference_id: z.string().optional().describe("Your own reference for the order"),
        display_name: z.string().optional().describe("Order display name"),
        items: z
          .array(
            z.object({
              action: z.enum(["CREATE", "UPDATE"]),
              product_id: z.string().min(1).describe("Ion product ID"),
              sku_id: z.string().min(1).describe("SKU ID"),
              plan_id: z.string().min(1).describe("Plan ID"),
              quantity: z.number().int().min(0),
              resource_id: z.string().optional().describe("Existing subscription/resource ID (required for UPDATE)"),
              reference_id: z.string().optional(),
              end_customer_po: z.string().optional(),
              reseller_po: z.string().optional(),
              attributes: nameValueList.default([]),
              add_ons: z
                .array(
                  z.object({
                    id: z.string(),
                    add_on_id: z.string(),
                    plan_id: z.string(),
                    action: z.enum(["CREATE", "UPDATE"]),
                    quantity: z.number().int().min(0)
                  })
                )
                .optional()
            })
          )
          .min(1)
          .describe("Order lines")
      }),
      annotations: CREATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}/orders`,
        body: {
          referenceId: a.reference_id,
          displayName: a.display_name,
          orderItems: a.items.map(item => ({
            action: item.action,
            productId: item.product_id,
            skuId: item.sku_id,
            planId: item.plan_id,
            quantity: item.quantity,
            resourceId: item.resource_id,
            referenceId: item.reference_id,
            endCustomerPO: item.end_customer_po,
            resellerPO: item.reseller_po,
            attributes: item.attributes,
            addOns: item.add_ons?.map(addOn => ({
              id: addOn.id,
              addOnId: addOn.add_on_id,
              planId: addOn.plan_id,
              action: addOn.action,
              quantity: addOn.quantity
            }))
          }))
        },
        signal
      })
  );

  defineTool(
    server,
    "ion_cancel_order",
    {
      title: "Cancel Order",
      description: "Cancel an order. Only orders in status NEW or ON_HOLD can be cancelled. Confirm with the user first.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        customer_id: customerIdArg,
        order_id: z.string().min(1).describe("Order ID")
      }),
      annotations: DELETE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/customers/${seg(a.customer_id)}/orders/${seg(a.order_id)}:cancel`,
        body: {},
        signal
      })
  );
}
