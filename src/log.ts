import { config } from "./config.js";

const levels = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof levels;
const threshold = levels[(config.logLevel as Level) in levels ? (config.logLevel as Level) : "info"];

/** Logs go to stderr so stdio transport stays clean. */
function write(level: Level, message: string, extra?: Record<string, unknown>): void {
  if (levels[level] < threshold) return;
  const line = { time: new Date().toISOString(), level, msg: message, ...extra };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}

export const log = {
  debug: (m: string, e?: Record<string, unknown>) => write("debug", m, e),
  info: (m: string, e?: Record<string, unknown>) => write("info", m, e),
  warn: (m: string, e?: Record<string, unknown>) => write("warn", m, e),
  error: (m: string, e?: Record<string, unknown>) => write("error", m, e)
};
