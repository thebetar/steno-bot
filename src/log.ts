// Minimal logger to stderr (journald adds timestamps). Every line, including
// error stacks, is scrubbed of secret values before it is written.

import { inspect } from "node:util";

export const REDACTED = "[REDACTED]";

let secrets: string[] = [];
let sink: (line: string) => void = (line) => process.stderr.write(line + "\n");

export function setSecrets(values: Iterable<string>): void {
  secrets = [...new Set([...values].filter((v) => v.length > 0))].sort((a, b) => b.length - a.length);
}

export function setSink(fn: (line: string) => void): void {
  sink = fn;
}

export function redact(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join(REDACTED);
  return out;
}

function format(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
  return inspect(arg, { depth: 4, breakLength: Infinity });
}

function write(level: string, scope: string, args: unknown[]): void {
  sink(redact(`${level} ${scope}: ${args.map(format).join(" ")}`));
}

export interface Logger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export function logger(scope: string): Logger {
  return {
    info: (...a) => write("INFO", scope, a),
    warn: (...a) => write("WARNING", scope, a),
    error: (...a) => write("ERROR", scope, a),
  };
}
