import type {
  RuntimePlan,
  RuntimeStep,
  ValidationIssue,
  WorkflowNodeType,
} from "api-ir";

/**
 * Transport-neutral invocation data. The engine never interprets `method`,
 * `path`, `headers` or `params`; they are optional hints consumed only by the
 * default handlers that delegate to API-IR trigger semantics.
 */
export interface WorkflowRequest {
  /** Caller-supplied correlation id. Defaults to the stable string `execution`. */
  id?: string;
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  /** Opaque input payload; the engine passes it through untouched. */
  body?: unknown;
}

export interface ExecutionEvent {
  type: "step" | "step.error" | "execution.error" | "cycle.detected";
  nodeId: string;
}

export interface StepRecord {
  output?: unknown;
  error?: unknown;
  branch?: string | null;
}

/** Structured failure attached to the context when a step fails. */
export interface ExecutionFailure {
  code: string;
  message: string;
  detail?: unknown;
}

/**
 * Mutable per-invocation state. Nothing here depends on HTTP: handlers decide
 * what (if anything) the terminal `result` means for their transport.
 */
export interface ExecutionContext {
  id: string;
  request: WorkflowRequest;
  /** Value flowing between steps. Starts as a clone of `request.body`. */
  payload: unknown;
  steps: Record<string, StepRecord>;
  datasets: Record<string, unknown[]>;
  events: ExecutionEvent[];
  /** Last error observed during the run, including errors handled by a branch. */
  failure: ExecutionFailure | null;
  /** Terminal value produced by a handler (e.g. by the default response handler). */
  result: unknown;
  stopped: boolean;
  /** Active step; non-null only while a handler is executing. */
  step: CoreStep | null;
  /** Plan being executed; set by `runGraph`. */
  plan: RuntimePlan | null;
}

/** Branch ports understood by the built-in resolution rules. */
export type BranchPort = "next" | "invalid" | "error" | "empty";

/**
 * A handler result. Returning a plain value is sugar for `{ output: value }`;
 * returning an object with one of these control keys is treated as structured.
 * Use `output(...)` to return a payload that itself has a control-like key.
 */
export interface NodeResult {
  output?: unknown;
  error?: unknown;
  invalid?: boolean;
  empty?: boolean;
  /** Explicit port override; `null` terminates the run. */
  branch?: string | null;
}

export type NodeHandler = (
  config: Record<string, unknown>,
  context: ExecutionContext,
) => unknown | Promise<unknown>;

export type HandlerRegistry = Record<string, NodeHandler>;

/** RuntimeStep enriched with per-port targets reconstructed by `compilePlan`. */
export interface CoreStep extends RuntimeStep {
  branches?: Record<string, string>;
}

export interface CorePlan extends Omit<RuntimePlan, "steps"> {
  steps: CoreStep[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const CONTROL_KEYS = ["output", "error", "invalid", "empty", "branch"] as const;

export function isNodeResult(value: unknown): value is NodeResult {
  return isRecord(value) && CONTROL_KEYS.some((key) => key in value);
}

export function normalizeResult(value: unknown): NodeResult {
  return isNodeResult(value) ? value : { output: value };
}

export function output(value: unknown): NodeResult {
  return { output: value };
}

export function failure(error: unknown): NodeResult {
  return { branch: "error", error };
}

export function branchResult(port: string | null, value?: unknown): NodeResult {
  return { branch: port, output: value };
}

export function toFailure(error: unknown): ExecutionFailure {
  if (isRecord(error) && typeof error.code === "string" && typeof error.message === "string") {
    return { code: error.code, message: error.message, detail: error };
  }
  if (error instanceof Error) {
    return { code: error.name || "ERROR", message: error.message };
  }
  return {
    code: "STEP_ERROR",
    message: typeof error === "string" ? error : "Step failed",
    detail: error,
  };
}

/** Thrown by `compilePlan` when API-IR validation rejects a workflow. */
export class WorkflowValidationError extends Error {
  readonly issues: ValidationIssue[];

  constructor(issues: ValidationIssue[]) {
    super(
      `Invalid workflow: ${issues.map((issue) => `${issue.code}: ${issue.message}`).join("; ")}`,
    );
    this.name = "WorkflowValidationError";
    this.issues = issues;
  }
}

/** Type-only marker used in tests and by consumers building typed registries. */
export type CoreNodeType = WorkflowNodeType;
