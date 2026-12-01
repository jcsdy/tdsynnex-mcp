import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { config } from "../config.js";
import { ionRequest, resolveAccountId, seg } from "../ion/client.js";
import { accountIdArg, defineTool, DELETE, jsonObject, numericId, READ, textResult, UPDATE } from "./common.js";

const reportIdArg = z
  .union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
  .describe("Report ID (from ion_list_reports)");

const reportBody = jsonObject
  .optional()
  .describe(
    `Report definition, as returned by ion_get_report. Edit specs.dateRangeOption, specs.columnFilters, specs.currencyOption or specs.rowsLimit to change what's returned. Omit to use the report's saved settings.`
  );

const reportsPath = (accountId: string | number | undefined, reportId?: string | number) =>
  `/api/v3/accounts/${resolveAccountId(accountId)}/reports${reportId !== undefined ? `/${seg(reportId)}` : ""}`;

const defaultBody = (reportId: string | number, report: Record<string, unknown> | undefined) =>
  report ?? { reportId: String(reportId) };

/** CSV responses can arrive as text or wrapped in JSON; return at most max_rows lines. */
function csvResult(data: unknown, maxRows: number) {
  let csv: string | undefined;
  if (typeof data === "string") csv = data;
  else if (data && typeof data === "object") {
    const found = Object.values(data as Record<string, unknown>).find(v => typeof v === "string" && v.includes(","));
    if (typeof found === "string") csv = found;
  }
  if (csv === undefined) return data;

  const lines = csv.split(/\r?\n/).filter(line => line.length > 0);
  const header = lines[0] ?? "";
  const rows = lines.slice(1);
  let shown = Math.min(rows.length, maxRows);
  const build = (n: number) => [header, ...rows.slice(0, n)].join("\n");
  let text = build(shown);
  while (shown > 1 && text.length > config.characterLimit) {
    shown = Math.floor(shown / 2);
    text = build(shown);
  }
  const note =
    shown < rows.length
      ? `\n\n[Showing ${shown} of ${rows.length} data rows. Narrow the report (date range / column filters) or raise max_rows to see more.]`
      : `\n\n[${rows.length} data rows]`;
  return textResult(text + note);
}

export function registerReportTools(server: McpServer): void {
  defineTool(
    server,
    "ion_list_reports",
    {
      title: "List Reports",
      description: `List the report definitions available to the account (billing, invoice, customer and usage reports), without data.
Typical flow: ion_list_reports -> ion_get_report (see its columns, filters, date range) -> ion_get_report_data or ion_get_report_csv.`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        module: z
          .enum([
            "REPORTS_REPORTS_MODULE",
            "DASHBOARDS_REPORTS_MODULE",
            "BUDGET_MANAGEMENT_REPORTS_MODULE",
            "INVOICE_REPORTS_MODULE",
            "V1_BILLING_REPORTS_MODULE",
            "CACHING_REPORTS_MODULE"
          ])
          .optional()
          .describe("Restrict to one reports module")
      }),
      annotations: READ
    },
    async (a, signal) => ionRequest({ path: reportsPath(a.account_id), query: { module: a.module }, signal })
  );

  defineTool(
    server,
    "ion_get_report_metadata",
    {
      title: "Get Report Metadata",
      description: "Get a report's definition (specs) without data. Lighter than ion_get_report.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        report_id: reportIdArg,
        include_metadata: z.boolean().optional()
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({ path: reportsPath(a.account_id, a.report_id), query: { includeMetadata: a.include_metadata }, signal })
  );

  defineTool(
    server,
    "ion_get_report",
    {
      title: "Get Report",
      description: `Get a report's full definition with populated specs (all columns, allowed filter values, date range and currency options), without data. Use the result as the "report" argument of ion_get_report_data / ion_get_report_csv after editing it.
Set details=true for the extended details view.`,
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        report_id: reportIdArg,
        report: reportBody,
        details: z.boolean().default(false)
      }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `${reportsPath(a.account_id, a.report_id)}/${a.details ? "details" : "report"}`,
        body: defaultBody(a.report_id, a.report),
        signal
      })
  );

  defineTool(
    server,
    "ion_get_report_data",
    {
      title: "Get Report Data",
      description: `Run a report and return its data as JSON. Reports can be large: prefer a narrow date range and column filters, or use ion_get_report_csv for tabular output.

Example: { report_id: "123" } runs the report with its saved settings.`,
      inputSchema: z.strictObject({ account_id: accountIdArg, report_id: reportIdArg, report: reportBody }),
      annotations: READ
    },
    async (a, signal) =>
      ionRequest({
        method: "POST",
        path: `${reportsPath(a.account_id, a.report_id)}/data`,
        body: defaultBody(a.report_id, a.report),
        signal
      })
  );

  defineTool(
    server,
    "ion_get_report_csv",
    {
      title: "Get Report Data as CSV",
      description: "Run a report and return its data as CSV text (header + up to max_rows rows). Compact for tabular billing data.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        report_id: reportIdArg,
        report: reportBody,
        max_rows: z.number().int().min(1).max(10_000).default(500).describe("Maximum data rows to return")
      }),
      annotations: READ
    },
    async (a, signal) => {
      const data = await ionRequest({
        method: "POST",
        path: `${reportsPath(a.account_id, a.report_id)}/reportDataCsv`,
        body: defaultBody(a.report_id, a.report),
        signal
      });
      return csvResult(data, a.max_rows);
    }
  );

  defineTool(
    server,
    "ion_save_report",
    {
      title: "Save Report",
      description: "Save (update) a report's settings: columns, filters, date range, currency. Pass the full report object from ion_get_report with your edits. Confirm with the user first.",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        report_id: reportIdArg,
        report: jsonObject.describe("Full report definition with edits")
      }),
      annotations: UPDATE,
      write: true
    },
    async (a, signal) =>
      ionRequest({ method: "POST", path: reportsPath(a.account_id, a.report_id), body: a.report, signal })
  );

  defineTool(
    server,
    "ion_delete_report",
    {
      title: "Delete Report",
      description: "Permanently delete a saved report (if the user has permission). Confirm with the user first.",
      inputSchema: z.strictObject({ account_id: accountIdArg, report_id: reportIdArg }),
      annotations: DELETE,
      write: true
    },
    async (a, signal) => ionRequest({ method: "DELETE", path: reportsPath(a.account_id, a.report_id), signal })
  );

  defineTool(
    server,
    "ion_refresh_report_cache",
    {
      title: "Refresh Report Cache",
      description: "Ask Ion to refresh its cached billing data for a provider and report (e.g. after a billing period closes).",
      inputSchema: z.strictObject({
        account_id: accountIdArg,
        provider_id: numericId("Cloud provider ID"),
        report_id: reportIdArg,
        billing_period_start: z.string().optional().describe("ISO 8601 timestamp"),
        billing_period_end: z.string().optional().describe("ISO 8601 timestamp"),
        publish_time: z.string().optional().describe("ISO 8601 timestamp")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      write: true
    },
    async (a, signal) =>
      ionRequest({
        path: `/api/v3/accounts/${resolveAccountId(a.account_id)}/providers/${seg(a.provider_id)}/refreshCacheEnhanced`,
        query: {
          reportId: a.report_id,
          billingPeriodStart: a.billing_period_start,
          billingPeriodEnd: a.billing_period_end,
          publishTime: a.publish_time
        },
        signal
      })
  );
}
