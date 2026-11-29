import { executePlan, type RuntimePlan } from "api-ir";

import { cloneValue } from "./context.ts";
import {
  branchResult,
  failure,
  isRecord,
  output,
  type ExecutionContext,
  type HandlerRegistry,
  type NodeHandler,
  type NodeResult,
} from "./types.ts";

export interface DefaultHandlerOptions {
  /** Injected fetch implementation; defaults to the ambient `fetch`. */
  fetchImpl?: typeof fetch;
}

function isEmptyOutput(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

/**
 * Builds a handler that executes exactly one step through API-IR's
 * `executePlan`, preserving its template, validation and response semantics.
 * Only this subset of engine state is projected back into the context:
 *
 * - `context.payload` becomes the step output (trigger keeps the input body).
 * - `database-query` inserts are mirrored into `context.datasets`.
 * - `http-response` writes status/headers/body to `context.result`.
 * - `validate` maps `VALIDATION_FAILED` to the `invalid` port, `database-query`
 *   maps an empty read to `empty`, and all other failures map to `error`.
 *
 * Templates and validation rules are resolved by API-IR against the original
 * request body and the current datasets; the `steps.*` template root is scoped to the delegated
 * single step. Callers needing richer cross-step templates can supply custom
 * handlers that write to `context.steps` themselves.
 */
export function createApiIrHandler(options: DefaultHandlerOptions = {}): NodeHandler {
  return async (config, context): Promise<NodeResult> => {
    const step = context.step;
    const base = context.plan;
    if (step === null || base === null) {
      return failure({ code: "NO_ACTIVE_STEP", message: "No active step to delegate" });
    }

    const stepPlan: RuntimePlan = {
      ...base,
      steps: [{ id: step.id, type: step.type, config: { ...config }, next: null }],
      datasets: context.datasets,
    };

    const result = await executePlan(
      stepPlan,
      {
        method: context.request.method,
        path: context.request.path,
        headers: context.request.headers,
        params: context.request.params,
        body: cloneValue(context.request.body),
      },
      { fetchImpl: options.fetchImpl },
    );

    const record = result.steps[step.id];
    if (record !== undefined && "error" in record) {
      const error = record.error;
      if (step.type === "validate" && isRecord(error) && error.code === "VALIDATION_FAILED") {
        return { branch: "invalid", output: error.issues ?? error, error };
      }
      return failure(error);
    }

    const value = record !== undefined && "output" in record ? record.output : undefined;

    if (
      step.type === "database-query" &&
      typeof config.operation === "string" &&
      config.operation.toLowerCase() === "insert" &&
      value !== undefined
    ) {
      const table = typeof config.table === "string" ? config.table : "";
      if (table !== "" && Array.isArray(context.datasets[table])) {
        context.datasets[table].push(cloneValue(value));
      }
    }

    if (step.type === "http-trigger") {
      return output(context.payload);
    }

    if (step.type === "http-response") {
      context.result = {
        status: result.status,
        headers: { ...result.headers },
        body: cloneValue(result.body),
      };
      return output(value);
    }

    if (
      step.type === "database-query" &&
      (config.operation === undefined ||
        config.operation === "find" ||
        config.operation === "findOne") &&
      isEmptyOutput(value)
    ) {
      return branchResult("empty", value);
    }

    return output(value);
  };
}

/** Default registry for the six API-IR core node types. */
export function createDefaultHandlers(options: DefaultHandlerOptions = {}): HandlerRegistry {
  const handler = createApiIrHandler(options);
  return {
    "http-trigger": handler,
    validate: handler,
    transform: handler,
    "database-query": handler,
    "http-request": handler,
    "http-response": handler,
  };
}

export const defaultHandlers: HandlerRegistry = createDefaultHandlers();

/** Helper for callers that need to read/write a step's record safely. */
export function readStepOutput(context: ExecutionContext, stepId: string): unknown {
  return context.steps[stepId]?.output;
}
