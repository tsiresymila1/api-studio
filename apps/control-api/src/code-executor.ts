import { runInNewContext } from "node:vm";
import type { CodeExecutor } from "api-ir";

/**
 * Bounded JavaScript executor for `code` workflow steps.
 * The code receives only the execution snapshot as plain data and has no
 * access to require, process, fetch, timers or the filesystem.
 */
export function createCodeExecutor(): CodeExecutor {
  return async ({ source, timeoutMs, input }) => {
    const snapshot = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
    const prelude = Object.entries(snapshot)
      .map(([key, value]) => `const ${key} = ${JSON.stringify(value)};`)
      .join("\n");
    const script = `(function () { "use strict"; ${prelude}\n${source}\n})()`;
    const context = Object.create(null) as Record<string, unknown>;
    const result = runInNewContext(script, context, {
      timeout: timeoutMs,
      displayErrors: false,
      filename: "code-step.js",
      microtaskMode: "afterEvaluate",
    });
    const output = result === undefined ? null : JSON.parse(JSON.stringify(result));
    const bytes = JSON.stringify(output)?.length ?? 0;
    if (bytes > 64_000) throw new Error("Code output exceeds the 64 KB limit.");
    return { output };
  };
}
