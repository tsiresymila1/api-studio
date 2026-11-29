import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { cronMatches, dispatchWebhooks, runDueSchedules } from "./automation.ts";
import { Store } from "./store.ts";

const dir = mkdtempSync(join(tmpdir(), "automation-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("cronMatches supports wildcards, lists, ranges and steps", () => {
  const date = new Date(2026, 10, 29, 14, 5, 0);
  assert.equal(cronMatches("* * * * *", date), true);
  assert.equal(cronMatches("5 14 * * *", date), true);
  assert.equal(cronMatches("0 14 * * *", date), false);
  assert.equal(cronMatches("*/5 * * * *", date), true);
  assert.equal(cronMatches("0-59 14 * * *", date), true);
  assert.equal(cronMatches("bad expression", date), false);
});

test("runDueSchedules executes due schedules and records an event", async () => {
  const store = new Store(join(dir, "schedules.sqlite"));
  try {
    const workspace = store.createWorkspace("Acme", "owner-id");
    const project = store.createProject(workspace.id, "Payments");
    store.createApi({
      id: "demo",
      name: "Demo",
      version: "1.0.0",
      basePath: "/",
      endpoints: [
        {
          id: "hello",
          name: "Hello",
          method: "GET",
          path: "/hello",
          workflow: {
            nodes: [
              { id: "trigger", type: "http-trigger", position: { x: 0, y: 0 }, config: { method: "GET", path: "/hello" } },
              { id: "response", type: "http-response", position: { x: 1, y: 0 }, config: { status: 200, bodyTemplate: "ok" } },
            ],
            edges: [{ id: "e1", source: "trigger", target: "response", sourceHandle: "next", targetHandle: "in" }],
          },
        },
      ],
      workspaceId: workspace.id,
      projectId: project.id,
    });
    store.createSchedule({
      apiId: "demo",
      endpointId: "hello",
      expression: "* * * * *",
      method: "GET",
      path: "/hello",
    });
    const executed = await runDueSchedules(store);
    assert.equal(executed, 1);
    assert.ok(store.listEvents().some((event) => event.type === "scheduled"));
    assert.ok(store.listSchedules("demo")[0]!.lastRunAt);
  } finally {
    store.close();
  }
});

test("webhooks receive signed event payloads", async () => {
  const requests: Array<{ body: string; signature: string }> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      requests.push({ body, signature: String(req.headers["x-api-studio-signature"] ?? "") });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const store = new Store(join(dir, "webhooks.sqlite"));
  try {
    const workspace = store.createWorkspace("Acme", "owner-id");
    store.createWebhook({
      workspaceId: workspace.id,
      name: "Local",
      url: `http://127.0.0.1:${port}/hook`,
      events: ["published"],
      secret: "webhook-secret",
    });
    dispatchWebhooks(store, workspace.id, {
      id: "evt-1",
      type: "published",
      apiId: "demo",
      at: new Date().toISOString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(requests.length, 1);
    const expected = createHmac("sha256", "webhook-secret").update(requests[0]!.body).digest("hex");
    assert.equal(requests[0]!.signature, `sha256=${expected}`);
    assert.equal(JSON.parse(requests[0]!.body).type, "published");
  } finally {
    store.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
