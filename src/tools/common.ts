/**
 * Shared helpers for tool registration: schemas, result formatting, read-only gating.
 */
import type { CallToolResult, McpServer, ToolAnnotations } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { config } from "../config.js";

// ---- Shared argument schemas ----

/** Numeric Ion IDs (account, customer) arrive as numbers or digit strings. */
export const numericId = (what: string) =>
  z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/, `${what} must be numeric`)]).describe(what);

export const accountIdArg = z
  .union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)])
  .optional()
  .describe("Reseller account ID in StreamOne Ion. Optional: defaults to the server's ION_ACCOUNT_ID.");

export const customerIdArg = numericId("Customer ID in StreamOne Ion (from ion_list_customers)");

export const nameValueList = z
  .array(z.object({ name: z.string(), value: z.string() }))
  .describe("Name/value pairs built from the product's provisioning template (see ion_get_provision_template).");

/** Free-form JSON object for complex bodies the API defines loosely. */
export const jsonObject = z.record(z.string(), z.unknown());

// ---- Result formatting ----

type JsonValue = unknown;

/** Finds the largest array in the value (top level, or one level down), to trim when over the limit. */
function largestArray(value: JsonValue): { holder: Record<string, unknown> | null; key: string | null; array: unknown[] } | null {
  if (Array.isArray(value)) return { holder: null, key: null, array: value };
  if (!value || typeof value !== "object") return null;
  let best: { holder: Record<string, unknown>; key: string; array: unknown[] } | null = null;
  const visit = (obj: Record<string, unknown>) => {
    for (const [key, child] of Object.entries(obj)) {
      if (Array.isArray(child) && (!best || child.length > best.array.length)) best = { holder: obj, key, array: child };
    }
  };
  visit(value as Record<string, unknown>);
  if (!best) {
    for (const child of Object.values(value as Record<string, unknown>)) {
      if (child && typeof child === "object" && !Array.isArray(child)) visit(child as Record<string, unknown>);
    }
  }
  return best;
}

/**
 * Serialises API data as JSON text, staying under CHARACTER_LIMIT by returning fewer list
 * items (never by cutting JSON mid-way, unless a single item is itself too large).
 */
export function jsonResult(data: JsonValue, note?: string): CallToolResult {
  const limit = config.characterLimit;
  let text = JSON.stringify(data ?? null);

  if (text.length > limit) {
    const copy = structuredClone(data);
    const target = largestArray(copy);
    if (target && target.array.length > 1) {
      const total = target.array.length;
      let keep = total;
      const render = (n: number) => {
        const sliced = target.array.slice(0, n);
        let shaped: JsonValue;
        if (target.holder && target.key) {
          target.holder[target.key] = sliced;
          shaped = copy;
        } else {
          shaped = sliced;
        }
        return JSON.stringify({
          _truncated: `Response too large: showing the first ${n} of ${total} items in "${target.key ?? "result"}". Request a smaller page (page_size/limit) or narrower filters to see the rest.`,
          data: shaped
        });
      };
      do {
        keep = Math.max(1, Math.floor(keep / 2));
        text = render(keep);
      } while (keep > 1 && text.length > limit);
    }
    if (text.length > limit) {
      text = `${text.slice(0, limit)}\n…[output cut at ${limit} characters; request less data]`;
    }
  }

  const content: CallToolResult["content"] = [{ type: "text", text }];
  if (note) content.push({ type: "text", text: note });
  return { content };
}

/** Wraps a finished CallToolResult so defineTool passes it through instead of JSON-encoding it. */
export class ToolResult {
  constructor(readonly result: CallToolResult) {}
}

export function textResult(text: string): ToolResult {
  return new ToolResult({ content: [{ type: "text", text }] });
}

// ---- Registration ----

export interface ToolSpec<S extends z.ZodObject> {
  title: string;
  description: string;
  inputSchema: S;
  annotations: ToolAnnotations;
  /** Write tools are hidden when READ_ONLY=true. */
  write?: boolean;
}

export const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
export const CREATE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
export const UPDATE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
export const DELETE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };

/**
 * Registers a tool whose handler returns raw API data (formatted with jsonResult) or a
 * ToolResult.
 */
export function defineTool<S extends z.ZodObject>(
  server: McpServer,
  name: string,
  spec: ToolSpec<S>,
  run: (args: z.infer<S>, signal: AbortSignal) => Promise<unknown>
): void {
  if (spec.write && config.readOnly) return;
  const register = server.registerTool.bind(server) as (
    name: string,
    config: Record<string, unknown>,
    cb: (args: z.infer<S>, ctx: { mcpReq: { signal: AbortSignal } }) => Promise<CallToolResult>
  ) => unknown;

  register(
    name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: spec.inputSchema,
      annotations: { title: spec.title, ...spec.annotations }
    },
    async (args, ctx) => {
      const result = await run(args, ctx.mcpReq.signal);
      if (result instanceof ToolResult) return result.result;
      return jsonResult(result);
    }
  );
}
