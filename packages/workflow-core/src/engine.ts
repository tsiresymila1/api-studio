import {
  compileWorkflow,
  getNodeDefinition,
  type CompileIds,
  type RuntimePlan,
  type RuntimeStep,
  type WorkflowDefinition,
} from "api-ir";

import { cloneValue } from "./context.ts";
import { defaultHandlers } from "./handlers.ts";
import {
  WorkflowValidationError,
  isRecord,
  normalizeResult,
  toFailure,
  type CorePlan,
  type CoreStep,
  type ExecutionContext,
  type HandlerRegistry,
  type NodeResult,
} from "./types.ts";

/**
 * Compiles a workflow with API-IR (so all structural/validation rules are
 * shared) and reconstructs per-port targets that the linear RuntimePlan drops.
 * Invalid workflows throw `WorkflowValidationError` instead of yielding a plan.
 */
export function compilePlan(
  workflow: WorkflowDefinition,
  ids: CompileIds = {},
): CorePlan {
  const compiled = compileWorkflow(workflow, ids);
  if (compiled.plan === null) throw new WorkflowValidationError(compiled.issues);

  const branches: Record<string, Record<string, string>> = {};
  for (const step of compiled.plan.steps) {
    const targets: Record<string, string> = {};
    const declared = getNodeDefinition(step.type)?.outputs ?? [];
    const fallback = declared[0] ?? "next";
    for (const edge of workflow.edges ?? []) {
      if (edge.source !== step.id) continue;
      targets[edge.sourceHandle ?? fallback] = edge.target;
    }
    branches[step.id] = targets;
  }

  return {
    ...compiled.plan,
    steps: compiled.plan.steps.map((step) => ({
      ...step,
      branches: branches[step.id] ?? {},
    })),
  };
}

/** Chooses the branch port for a result using a fixed precedence. */
export function resolveBranchPort(result: NodeResult): string | null {
  if (result.branch !== undefined) return result.branch;
  if (result.error !== undefined && result.error !== null) return "error";
  if (result.invalid === true) return "invalid";
  if (result.empty === true) return "empty";
  return "next";
}

/**
 * Resolves the next step id for `step` and `result`. Explicit `branches` (from
 * `compilePlan`) win; otherwise only the linear `next` pointer is available and
 * non-`next` branches terminate the run.
 */
export function resolveNext(step: RuntimeStep, result: NodeResult): string | null {
  const port = resolveBranchPort(result);
  if (port === null) return null;

  const core = step as CoreStep;
  if (core.branches !== undefined && Object.prototype.hasOwnProperty.call(core.branches, port)) {
    return core.branches[port] ?? null;
  }
  if (port === "next") return step.next ?? null;
  return null;
}

function toCoreSteps(plan: RuntimePlan): CoreStep[] {
  const core = plan as CorePlan;
  const branchMap = new Map<string, Record<string, string> | undefined>(
    (core.steps ?? []).map((step) => [step.id, step.branches]),
  );
  return (plan.steps ?? []).map((step) => ({
    ...step,
    branches: branchMap.get(step.id),
  }));
}

function emit(context: ExecutionContext, type: "step" | "step.error" | "execution.error" | "cycle.detected", nodeId: string): void {
  context.events.push({ type, nodeId });
}

function fail(context: ExecutionContext, failure: ReturnType<typeof toFailure>): void {
  context.failure = failure;
  context.stopped = true;
  emit(context, "execution.error", context.step?.id ?? "");
}

function describeThrown(error: unknown): NodeResult["error"] {
  if (error instanceof Error) return { code: error.name || "ERROR", message: error.message };
  if (isRecord(error)) return cloneValue(error);
  return { code: "HANDLER_ERROR", message: String(error) };
}

/**
 * Walks a compiled plan deterministically. Handlers are keyed by node type and
 * receive `(config, context)`; they never see HTTP objects. The function never
 * rejects: failures become `context.failure` plus a structured step record.
 */
export async function runGraph(
  plan: RuntimePlan,
  context: ExecutionContext,
  handlers: Partial<HandlerRegistry> = defaultHandlers,
): Promise<ExecutionContext> {
  context.plan = plan;
  const steps = toCoreSteps(plan);

  const seenIds = new Set<string>();
  for (const step of steps) {
    if (seenIds.has(step.id)) {
      context.step = step;
      fail(context, {
        code: "DUPLICATE_STEP_ID",
        message: `Duplicate step id in plan: ${step.id}`,
      });
      context.step = null;
      return context;
    }
    seenIds.add(step.id);
  }

  if (Object.keys(context.datasets).length === 0 && isRecord(plan.datasets)) {
    for (const [table, rows] of Object.entries(plan.datasets)) {
      context.datasets[table] = Array.isArray(rows) ? cloneValue(rows) : [];
    }
  }

  const visited = new Set<string>();
  let index = 0;

  while (index >= 0 && index < steps.length && !context.stopped) {
    const step = steps[index];
    if (visited.has(step.id)) {
      context.step = step;
      context.failure = {
        code: "CYCLE_DETECTED",
        message: `Cycle detected while re-entering step ${step.id}`,
      };
      context.stopped = true;
      emit(context, "cycle.detected", step.id);
      context.step = null;
      return context;
    }
    visited.add(step.id);

    context.step = step;
    const handler = handlers[step.type];

    if (typeof handler !== "function") {
      fail(context, {
        code: "UNSUPPORTED_NODE_TYPE",
        message: `No handler registered for node type ${String(step.type)}`,
      });
      break;
    }

    let raw: unknown;
    try {
      raw = await handler({ ...(step.config ?? {}) }, context);
    } catch (error) {
      const described = describeThrown(error);
      context.steps[step.id] = { error: described, branch: "error" };
      context.failure = toFailure(described);
      emit(context, "step.error", step.id);
      context.stopped = true;
      break;
    }

    const result = normalizeResult(raw);
    const branch = resolveBranchPort(result);
    context.steps[step.id] =
      result.error !== undefined && result.error !== null
        ? { error: result.error, branch }
        : { output: result.output, branch };
    if (Object.prototype.hasOwnProperty.call(result, "output")) {
      context.payload = result.output;
    }
    if (result.error !== undefined && result.error !== null) {
      context.failure = toFailure(result.error);
      emit(context, "step.error", step.id);
    } else {
      emit(context, "step", step.id);
    }

    const nextId = resolveNext(step, result);
    if (nextId === null) {
      context.stopped = true;
      break;
    }
    const nextIndex = steps.findIndex((candidate) => candidate.id === nextId);
    if (nextIndex === -1) {
      context.step = step;
      fail(context, {
        code: "UNKNOWN_NEXT_STEP",
        message: `Step ${step.id} points to missing step ${nextId}`,
      });
      break;
    }
    index = nextIndex;
  }

  context.step = null;
  return context;
}
