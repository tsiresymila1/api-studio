import { isRecord, type ExecutionContext, type WorkflowRequest } from "./types.ts";

/** Copies plain JSON-like values so callers never observe engine mutations. */
export function cloneValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== "object") return value;
  const cached = seen.get(value);
  if (cached !== undefined) return cached as T;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(cloneValue(item, seen));
    return out as T;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [key, item] of Object.entries(value)) out[key] = cloneValue(item, seen);
    return out as T;
  }
  return value;
}

/**
 * Creates fresh, deterministic execution state for one invocation. No clock,
 * randomness or transport object is consulted.
 */
export function createExecutionContext(request: WorkflowRequest = {}): ExecutionContext {
  const source = isRecord(request) ? request : {};
  const copied = cloneValue(source) as unknown as WorkflowRequest;
  return {
    id: typeof copied.id === "string" && copied.id !== "" ? copied.id : "execution",
    request: copied,
    payload: cloneValue(copied.body),
    steps: {},
    datasets: {},
    events: [],
    failure: null,
    result: null,
    stopped: false,
    step: null,
    plan: null,
  };
}
