import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ionRequest, seg } from "../ion/client.js";
import { CREATE, customerIdArg, defineTool, DELETE, nameValueList, READ, UPDATE } from "./common.js";

const cartStatus = z.enum(["OPEN", "SAVED_FOR_LATER", "CHECKED_OUT", "QUOTE"]);
const payment = z
  .object({
    payment_type: z.enum(["OFFLINE", "CREDIT_CARD"]).optional(),
    credit_card_name: z.string().optional()
  })
  .optional()
  .describe("Payment details");

const toPayment = (p: z.infer<typeof payment>) =>
  p ? { paymentType: p.payment_type, creditCardName: p.credit_card_name } : undefined;

const cartPath = (customerId: string | number, cartId?: string) =>
  `/api/v3/customers/${seg(customerId)}/carts${cartId ? `/${seg(cartId)}` : ""}`;

const cartIdArg = z.string().min(1).describe("Cart ID (from ion_list_carts / ion_create_cart)");
const cartItemIdArg = z.string().min(1).describe("Cart item ID (from ion_get_cart / ion_list_cart_items)");

const cartItemFields = {
  plan_name: z.string().min(1).describe("Plan resource name from the catalog (product/SKU/plan path as returned by ion_get_product)"),
  quantity: z.number().int().min(1),
  payment,
  add_on: z
    .object({
      plan_id: z.string(),
      display_name: z.string(),
      parent: z.string().optional(),
      parent_identifier: z.string().optional()
    })
    .optional()
    .describe("Add-on to include with this item")
};

type CartItemArgs = {
  plan_name: string;
  quantity: number;
  payment?: z.infer<typeof payment>;
  add_on?: { plan_id: string; display_name: string; parent?: string; parent_identifier?: string };
};

const toCartItem = (a: CartItemArgs) => ({
  planName: a.plan_name,
  quantity: a.quantity,
  payment: toPayment(a.payment),
  addOns: a.add_on
    ? {
        planId: a.add_on.plan_id,
        displayName: a.add_on.display_name,
        parent: a.add_on.parent,
        parentIdentifier: a.add_on.parent_identifier
      }
    : undefined
});

export function registerCartTools(server: McpServer): void {
  defineTool(
    server,
    "ion_list_carts",
    {
      title: "List Carts",
      description: `List a customer's carts with a given status (summary view). Carts are an alternative to ion_create_order: build a cart of items, then ion_checkout_cart.`,
      inputSchema: z.strictObject({
        customer_id: customerIdArg,
        status: cartStatus.default("OPEN"),
        limit: z.number().int().min(1).max(500).default(50),
        offset: z.number().int().min(0).default(0),
        sort_by: z.string().optional(),
        sort_order: z.enum(["ASC", "DESC"]).optional()
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        path: cartPath(a.customer_id),
        query: {
          status: a.status,
          "pagination.limit": a.limit,
          "pagination.offset": a.offset,
          "pagination.sortBy": a.sort_by,
          "pagination.sortOrder": a.sort_order
        },
        signal
      })
  );

  defineTool(
    server,
    "ion_get_cart",
    {
      title: "Get Cart",
      description: "Get a cart with its items, totals and status.",
      inputSchema: z.strictObject({ customer_id: customerIdArg, cart_id: cartIdArg }),
      annotations: READ
    },
    async (a, signal) => ionRequest({ path: cartPath(a.customer_id, a.cart_id), signal })
  );

  defineTool(
    server,
    "ion_create_cart",
    {
      title: "Create Cart",
      description: "Create a new cart for a customer. Add items with ion_add_cart_item, then ion_checkout_cart.",
      inputSchema: z.strictObject({
        customer_id: customerIdArg,
        display_name: z.string().optional().describe("Cart display name"),
        status: cartStatus.default("OPEN"),
        currency_code: z.string().optional().describe("ISO currency, e.g. USD, GBP"),
        user_name: z.string().optional(),
        payment
      }),
      annotations: CREATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: cartPath(a.customer_id),
        body: {
          cartDisplayName: a.display_name,
          status: a.status,
          currencyCode: a.currency_code,
          userName: a.user_name,
          payment: toPayment(a.payment)
        },
        signal
      })
  );

  defineTool(
    server,
    "ion_update_cart",
    {
      title: "Update Cart",
      description: "Update a cart's name, status (e.g. SAVED_FOR_LATER, QUOTE), currency or payment details.",
      inputSchema: z.strictObject({
        customer_id: customerIdArg,
        cart_id: cartIdArg,
        display_name: z.string().optional(),
        status: cartStatus.optional(),
        currency_code: z.string().optional(),
        user_name: z.string().optional(),
        payment
      }),
      annotations: UPDATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "PUT",
        path: cartPath(a.customer_id, a.cart_id),
        body: {
          cartDisplayName: a.display_name,
          status: a.status,
          currencyCode: a.currency_code,
          userName: a.user_name,
          payment: toPayment(a.payment)
        },
        signal
      })
  );

  defineTool(
    server,
    "ion_delete_cart",
    {
      title: "Delete Cart",
      description: "Clear or delete a cart. Confirm with the user first.",
      inputSchema: z.strictObject({ customer_id: customerIdArg, cart_id: cartIdArg }),
      annotations: DELETE,
      write: true
    },
    async (a, signal) => ionRequest({ method: "DELETE", path: cartPath(a.customer_id, a.cart_id), signal })
  );

  defineTool(
    server,
    "ion_checkout_cart",
    {
      title: "Checkout Cart",
      description: `Check out a cart, which PLACES REAL, BILLABLE ORDERS for every item in it. Show the user the cart contents and total (ion_get_cart) and get explicit confirmation first.
provision_data supplies the vendor-required attributes per cart item (see ion_get_provision_template).`,
      inputSchema: z.strictObject({
        customer_id: customerIdArg,
        cart_id: cartIdArg,
        total_calculated_value: z.number().int().optional().describe("Expected cart total, as shown by ion_get_cart"),
        provision_data: z
          .array(z.object({ cart_item_id: z.number().int(), attributes: nameValueList }))
          .default([])
      }),
      annotations: CREATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `${cartPath(a.customer_id, a.cart_id)}:checkout`,
        body: {
          totalCalculatedValue: a.total_calculated_value,
          provisionData: a.provision_data.map(p => ({ cartItemId: p.cart_item_id, attributes: p.attributes }))
        },
        signal
      })
  );

  // ---- Cart items ----

  defineTool(
    server,
    "ion_list_cart_items",
    {
      title: "List Cart Items",
      description: "List the items in a cart.",
      inputSchema: z.strictObject({ customer_id: customerIdArg, cart_id: cartIdArg }),
      annotations: READ
    },
    async (a, signal) => ionRequest({ path: `${cartPath(a.customer_id, a.cart_id)}/cartItems`, signal })
  );

  defineTool(
    server,
    "ion_get_cart_item",
    {
      title: "Get Cart Item",
      description: "Get one cart item in detail.",
      inputSchema: z.strictObject({ customer_id: customerIdArg, cart_id: cartIdArg, cart_item_id: cartItemIdArg }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({ path: `${cartPath(a.customer_id, a.cart_id)}/cartItems/${seg(a.cart_item_id)}`, signal })
  );

  defineTool(
    server,
    "ion_add_cart_item",
    {
      title: "Add Cart Item",
      description: "Add a product plan to a cart.",
      inputSchema: z.strictObject({ customer_id: customerIdArg, cart_id: cartIdArg, ...cartItemFields }),
      annotations: CREATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({ method: "POST", path: `${cartPath(a.customer_id, a.cart_id)}/cartItems`, body: toCartItem(a), signal })
  );

  defineTool(
    server,
    "ion_update_cart_item",
    {
      title: "Update Cart Item",
      description: "Change a cart item's plan, quantity, payment or add-on.",
      inputSchema: z.strictObject({
        customer_id: customerIdArg,
        cart_id: cartIdArg,
        cart_item_id: cartItemIdArg,
        ...cartItemFields
      }),
      annotations: UPDATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({
        method: "PUT",
        path: `${cartPath(a.customer_id, a.cart_id)}/cartItems/${seg(a.cart_item_id)}`,
        body: toCartItem(a),
        signal
      })
  );

  defineTool(
    server,
    "ion_delete_cart_item",
    {
      title: "Delete Cart Item",
      description: "Remove an item from a cart.",
      inputSchema: z.strictObject({ customer_id: customerIdArg, cart_id: cartIdArg, cart_item_id: cartItemIdArg }),
      annotations: DELETE,
      write: true
    },
    async (a, signal) =>
      ionRequest({ method: "DELETE", path: `${cartPath(a.customer_id, a.cart_id)}/cartItems/${seg(a.cart_item_id)}`, signal })
  );
}
