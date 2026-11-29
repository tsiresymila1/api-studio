import { createHmac } from "node:crypto";
import { compileWorkflow, executePlan, type ApiDefinition } from "api-ir";
import type { ControlPlaneEvent, Store } from "./store.ts";

/** Minimal 5-field cron matcher (minute, hour, day, month, weekday). */
export function cronMatches(expression: string, date: Date): boolean {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const values = [date.getMinutes(), date.getHours(), date.getDate(), date.getMonth() + 1, date.getDay()];
  return fields.every((field, index) => {
    if (field === "*") return true;
    if (field === "*") return true;
    return field.split(",").some((part) => {
      if (part.startsWith("*/")) {
        const step = Number(part.slice(2));
        return Number.isFinite(step) && step > 0 && values[index]! % step === 0;
      }
      const range = part.match(/^(\d+)(?:-(\d+))?(?:\/(\d+))?$/);
      if (!range) return false;
      const start = Number(range[1]);
      const end = range[2] === undefined ? start : Number(range[2]);
      const step = range[3] === undefined ? 1 : Number(range[3]);
      if (range[2] === undefined && step === 1) return values[index] === start;
      if (values[index]! < start || values[index]! > end) return false;
      return (values[index]! - start) % step === 0;
    });
  });
}

export function dispatchWebhooks(
  store: Store,
  workspaceId: string | undefined,
  event: ControlPlaneEvent,
): void {
  if (!workspaceId) return;
  for (const hook of store.listWebhooks(workspaceId)) {
    if (!hook.enabled) continue;
    const events = hook.events as string[];
    if (!events.includes("*") && !events.includes(event.type)) continue;
    const body = JSON.stringify({
      id: event.id,
      type: event.type,
      apiId: event.apiId,
      status: event.status ?? null,
      at: event.at,
    });
    const secret = store.getWebhookSecret(String(hook.id)) ?? "";
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    void fetch(String(hook.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-studio-signature": `sha256=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(3000),
    }).catch(() => undefined);
  }
}

export async function runDueSchedules(store: Store): Promise<number> {
  const now = new Date();
  let executed = 0;
  for (const schedule of store.listSchedules()) {
    if (!schedule.enabled || !cronMatches(String(schedule.expression), now)) continue;
    const api = store.getApi(String(schedule.apiId));
    if (!api) continue;
    const endpoint =
      api.endpoints.find((item) => item.id === schedule.endpointId) ?? api.endpoints[0];
    if (!endpoint) continue;
    const compiled = compileWorkflow(endpoint.workflow, {
      apiId: api.id,
      endpointId: endpoint.id,
      version: api.version,
      method: endpoint.method,
      path: endpoint.path,
    });
    if (!compiled.plan) continue;
    try {
      const result = await executePlan(compiled.plan, {
        method: String(schedule.method ?? endpoint.method),
        path: String(schedule.path ?? endpoint.path),
        body: schedule.body ?? {},
      });
      store.appendEvent({
        type: "scheduled",
        apiId: api.id,
        status: result.status,
        payload: { scheduleId: schedule.id },
      });
      executed += 1;
    } catch {
      // A failing schedule must not stop the others.
    }
    store.markScheduleRun(String(schedule.id));
  }
  return executed;
}

export function scheduleNeedsApi(schedule: Record<string, unknown>): string {
  return String(schedule.apiId ?? "");
}
