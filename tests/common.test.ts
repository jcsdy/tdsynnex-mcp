// Shared tool helpers: argument schemas, jsonResult size limiting, defineTool read-only gating.
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { config } from "../src/config.js";
import {
  accountIdArg,
  CREATE,
  DELETE,
  defineTool,
  jsonResult,
  numericId,
  READ,
  textResult,
  ToolResult,
  UPDATE
} from "../src/tools/common.js";

const originalLimit = config.characterLimit;
const originalReadOnly = config.readOnly;
afterEach(() => {
  config.characterLimit = originalLimit;
  config.readOnly = originalReadOnly;
});

const textOf = (result: ReturnType<typeof jsonResult>, index = 0) => (result.content[index] as { text: string }).text;

describe("argument schemas", () => {
  it("numericId accepts non-negative integers and digit strings only", () => {
    const id = numericId("Customer ID");
    expect(id.parse(12)).toBe(12);
    expect(id.parse("0012")).toBe("0012");
    for (const bad of [-1, 1.5, "12a", "", "1 2", null]) expect(id.safeParse(bad).success).toBe(false);
    expect(id.safeParse("abc").error?.issues.some(i => i.message === "Customer ID must be numeric")).toBe(true);
  });

  it("accountIdArg is optional and numeric", () => {
    expect(accountIdArg.parse(undefined)).toBeUndefined();
    expect(accountIdArg.parse("555")).toBe("555");
    expect(accountIdArg.safeParse("../1").success).toBe(false);
  });
});

describe("annotations", () => {
  it("mark reads as safe and writes as non-read-only", () => {
    expect(READ).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(CREATE).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(UPDATE).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(DELETE).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });
});

describe("jsonResult", () => {
  it("serialises data as one JSON text block", () => {
    const result = jsonResult({ a: 1 });
    expect(result.content).toEqual([{ type: "text", text: '{"a":1}' }]);
  });

  it("encodes undefined as null and appends a note block", () => {
    const result = jsonResult(undefined, "heads up");
    expect(result.content).toEqual([
      { type: "text", text: "null" },
      { type: "text", text: "heads up" }
    ]);
  });

  it("trims a top-level array to fit the limit, keeping whole items", () => {
    config.characterLimit = 500;
    const items = Array.from({ length: 100 }, (_, i) => ({ id: i, name: `item-${i}` }));
    const text = textOf(jsonResult(items));
    expect(text.length).toBeLessThanOrEqual(500);
    const parsed = JSON.parse(text) as { _truncated: string; data: { id: number }[] };
    expect(parsed._truncated).toMatch(/^Response too large: showing the first \d+ of 100 items in "result"/);
    expect(parsed.data[0]).toEqual({ id: 0, name: "item-0" });
    expect(parsed.data.length).toBeGreaterThan(1);
  });

  it("trims the largest nested array and keeps the other fields", () => {
    config.characterLimit = 600;
    const data = {
      nextPageToken: "tok",
      tags: ["a", "b"],
      customers: Array.from({ length: 80 }, (_, i) => ({ id: i, email: `user${i}@example.com` }))
    };
    const parsed = JSON.parse(textOf(jsonResult(data))) as {
      _truncated: string;
      data: typeof data;
    };
    expect(parsed._truncated).toContain('of 80 items in "customers"');
    expect(parsed._truncated).toContain("Request a smaller page");
    expect(parsed.data.nextPageToken).toBe("tok");
    expect(parsed.data.tags).toEqual(["a", "b"]);
    expect(parsed.data.customers.length).toBeLessThan(80);
  });

  it("looks one level down for the array to trim", () => {
    config.characterLimit = 400;
    const data = { page: { items: Array.from({ length: 50 }, (_, i) => ({ i, pad: "x".repeat(20) })) } };
    const parsed = JSON.parse(textOf(jsonResult(data))) as { _truncated: string; data: typeof data };
    expect(parsed._truncated).toContain('in "items"');
    expect(parsed.data.page.items.length).toBeLessThan(50);
  });

  it("does not mutate the caller's data", () => {
    config.characterLimit = 300;
    const data = { items: Array.from({ length: 40 }, (_, i) => ({ i, pad: "y".repeat(20) })) };
    jsonResult(data);
    expect(data.items).toHaveLength(40);
  });

  it("hard-cuts as a last resort when a single item is too large", () => {
    config.characterLimit = 100;
    const text = textOf(jsonResult({ blob: "z".repeat(1000) }));
    expect(text).toMatch(/^\{"blob":"z+\n…\[output cut at 100 characters; request less data\]$/);
  });

  it("leaves output under the limit untouched", () => {
    config.characterLimit = 1000;
    const data = { items: [1, 2, 3] };
    expect(textOf(jsonResult(data))).toBe(JSON.stringify(data));
  });
});

describe("textResult", () => {
  it("wraps text in a ToolResult that defineTool passes through", () => {
    const result = textResult("hello");
    expect(result).toBeInstanceOf(ToolResult);
    expect(result.result).toEqual({ content: [{ type: "text", text: "hello" }] });
  });
});

describe("defineTool", () => {
  type Registered = { name: string; config: Record<string, unknown>; cb: (args: unknown, ctx: unknown) => Promise<unknown> };

  function fakeServer() {
    const registered: Registered[] = [];
    const server = {
      registerTool: (name: string, config: Record<string, unknown>, cb: Registered["cb"]) => {
        registered.push({ name, config, cb });
      }
    } as unknown as McpServer;
    return { server, registered };
  }

  const spec = (write?: boolean) => ({
    title: "Do Thing",
    description: "Does the thing",
    inputSchema: z.strictObject({ x: z.number() }),
    annotations: write ? CREATE : READ,
    write
  });

  it("registers title, description, schema and annotations (with title)", () => {
    const { server, registered } = fakeServer();
    defineTool(server, "ion_thing", spec(), async () => ({}));
    expect(registered).toHaveLength(1);
    expect(registered[0].name).toBe("ion_thing");
    expect(registered[0].config).toMatchObject({
      title: "Do Thing",
      description: "Does the thing",
      annotations: { title: "Do Thing", ...READ }
    });
  });

  it("hides write tools in read-only mode but keeps read tools", () => {
    config.readOnly = true;
    const { server, registered } = fakeServer();
    defineTool(server, "ion_read", spec(false), async () => ({}));
    defineTool(server, "ion_write", spec(true), async () => ({}));
    expect(registered.map(r => r.name)).toEqual(["ion_read"]);
  });

  it("registers write tools when writes are enabled", () => {
    config.readOnly = false;
    const { server, registered } = fakeServer();
    defineTool(server, "ion_write", spec(true), async () => ({}));
    expect(registered.map(r => r.name)).toEqual(["ion_write"]);
  });

  it("passes args and the request's abort signal, and JSON-encodes the return value", async () => {
    const { server, registered } = fakeServer();
    const run = jest.fn(async (_args: { x: number }, _signal: AbortSignal) => ({ got: 1 }));
    defineTool(server, "ion_thing", spec(), run);
    const signal = new AbortController().signal;
    const result = await registered[0].cb({ x: 3 }, { mcpReq: { signal } });
    expect(run).toHaveBeenCalledWith({ x: 3 }, signal);
    expect(result).toEqual({ content: [{ type: "text", text: '{"got":1}' }] });
  });

  it("returns a ToolResult as-is", async () => {
    const { server, registered } = fakeServer();
    defineTool(server, "ion_thing", spec(), async () => textResult("raw"));
    await expect(registered[0].cb({ x: 1 }, { mcpReq: { signal: new AbortController().signal } })).resolves.toEqual({
      content: [{ type: "text", text: "raw" }]
    });
  });
});
