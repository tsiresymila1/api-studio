import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  NODE_REGISTRY,
  compileWorkflow,
  executePlan,
  type RuntimePlan,
  type RuntimeStep,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowNode,
  type WorkflowNodeType,
} from "./index.ts";

function step(
  id: string,
  type: WorkflowNodeType,
  config: Record<string, unknown> = {},
  next: string | null = null,
): RuntimeStep {
  return { id, type, config, next };
}

function makePlan(
  steps: RuntimeStep[],
  datasets: Record<string, unknown[]> = {},
): RuntimePlan {
  return {
    id: "plan-test",
    apiId: "api-test",
    endpointId: "ep-test",
    version: "1.0.0",
    method: "POST",
    path: "/orders",
    steps,
    datasets,
  };
}

function node(
  id: string,
  type: WorkflowNodeType,
  config: Record<string, unknown> = {},
): WorkflowNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    config: { ...NODE_REGISTRY[type].defaultConfig, ...config },
  };
}

function edge(id: string, source: string, target: string): WorkflowEdge {
  return { id, source, target, sourceHandle: "next", targetHandle: "in" };
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeIdleConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

test("runs a compiled workflow through all six node types", async () => {
  const requests: Array<{ method?: string; url?: string; token?: string; body: string }> = [];
  const server = await startServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on("end", () => {
      requests.push({
        method: req.method,
        url: req.url,
        token: req.headers["x-token"] as string | undefined,
        body: raw,
      });
      res.writeHead(201, { "content-type": "application/json", "x-upstream": "yes" });
      res.end(JSON.stringify({ echo: JSON.parse(raw), id: "upstream" }));
    });
  });

  try {
    const workflow: WorkflowDefinition = {
      nodes: [
        node("trigger", "http-trigger", { method: "POST", path: "/orders" }),
        node("validate", "validate", {
          rules: [{ field: "name", required: true, type: "string", minLength: 2 }],
        }),
        node("db", "database-query", {
          table: "users",
          operation: "find",
          filter: { id: 1 },
          data: { users: [{ id: 1, name: "Ada" }] },
        }),
        node("transform", "transform", {
          mapping: {
            name: "{{body.name}}",
            row: "{{dataset.users[0].name}}",
            param: "{{params.id}}",
          },
        }),
        node("call", "http-request", {
          method: "POST",
          url: `${server.url}/echo?x={{params.id}}`,
          headers: { "x-token": "{{headers.authorization}}" },
          bodyTemplate: '{"name":"{{steps.transform.output.name}}"}',
        }),
        node("response", "http-response", {
          status: 201,
          headers: { "x-upstream": "{{steps.call.output.headers.x-upstream}}" },
          bodyTemplate: "{{steps.call.output.body}}",
        }),
      ],
      edges: [
        edge("e1", "trigger", "validate"),
        edge("e2", "validate", "db"),
        edge("e3", "db", "transform"),
        edge("e4", "transform", "call"),
        edge("e5", "call", "response"),
      ],
    };
    const compiled = compileWorkflow(workflow);
    assert.deepEqual(compiled.issues, []);
    assert.ok(compiled.plan);

    const result = await executePlan(compiled.plan, {
      method: "POST",
      path: "/orders",
      headers: { Authorization: "Bearer t" },
      params: { id: "42" },
      body: { name: "Ada" },
    });

    assert.equal(result.status, 201);
    assert.deepEqual(result.headers, { "x-upstream": "yes" });
    assert.deepEqual(result.body, { echo: { name: "Ada" }, id: "upstream" });
    assert.deepEqual(Object.keys(result.steps), [
      "trigger", "validate", "db", "transform", "call", "response",
    ]);
    assert.deepEqual(result.steps.transform, {
      output: { name: "Ada", row: "Ada", param: "42" },
    });
    assert.deepEqual(result.steps.db, { output: [{ id: 1, name: "Ada" }] });
    assert.deepEqual(result.steps.response, {
      output: {
        status: 201,
        headers: { "x-upstream": "yes" },
        body: { echo: { name: "Ada" }, id: "upstream" },
      },
    });
    assert.deepEqual(result.events, [
      { type: "step", nodeId: "trigger" },
      { type: "step", nodeId: "validate" },
      { type: "step", nodeId: "db" },
      { type: "step", nodeId: "transform" },
      { type: "step", nodeId: "call" },
      { type: "step", nodeId: "response" },
    ]);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, "/echo?x=42");
    assert.equal(requests[0].token, "Bearer t");
    assert.deepEqual(JSON.parse(requests[0].body), { name: "Ada" });

    // `insert` and queries must not mutate the compiled plan.
    assert.deepEqual(compiled.plan.datasets.users, [{ id: 1, name: "Ada" }]);
  } finally {
    await server.close();
  }
});

test("http-trigger returns structured 404/405 results and defaults from the plan", async () => {
  const plan = makePlan([
    step("trigger", "http-trigger", { method: "POST", path: "/orders" }, "response"),
    step("response", "http-response", { status: 200, bodyTemplate: "ok" }),
  ]);

  const ok = await executePlan(plan, {});
  assert.equal(ok.status, 200);
  assert.equal(ok.body, "ok");
  assert.deepEqual(ok.steps.trigger, { output: { method: "POST", path: "/orders" } });

  const notFound = await executePlan(plan, { method: "POST", path: "/other" });
  assert.equal(notFound.status, 404);
  assert.deepEqual(notFound.body, {
    error: { code: "NOT_FOUND", message: "No endpoint matches POST /other" },
  });
  assert.deepEqual(Object.keys(notFound.steps), ["trigger"]);
  assert.equal((notFound.steps.trigger as { error: { code: string } }).error.code, "NOT_FOUND");

  const wrongMethod = await executePlan(plan, { method: "GET", path: "/orders/" });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, "POST");
  assert.equal(
    (wrongMethod.body as { error: { code: string } }).error.code,
    "METHOD_NOT_ALLOWED",
  );
  assert.deepEqual(wrongMethod.events, [
    { type: "step.error", nodeId: "trigger" },
  ]);
  assert.equal(wrongMethod.status, 405);
  assert.deepEqual(Object.keys(wrongMethod.steps), ["trigger"]);
});

test("validate stops with 422 on the first failing rule set and preserves issues", async () => {
  const plan = makePlan([
    step("trigger", "http-trigger", { method: "POST", path: "/orders" }, "validate"),
    step("validate", "validate", {
      rules: [
        { field: "name", required: true, type: "string", minLength: 3, pattern: "^[A-Z]" },
        { field: "tags", type: "array" },
      ],
    }, "response"),
    step("response", "http-response", { status: 200, bodyTemplate: "{{steps.validate.output}}" }),
  ]);

  const good = await executePlan(plan, {
    body: { name: "Ada", tags: ["a"] },
  });
  assert.equal(good.status, 200);
  assert.deepEqual(good.body, { name: "Ada", tags: ["a"] });

  const bad = await executePlan(plan, { body: { name: "ab", tags: "nope" } });
  assert.equal(bad.status, 422);
  const error = (bad.body as { error: { code: string; issues: unknown[] } }).error;
  assert.equal(error.code, "VALIDATION_FAILED");
  assert.deepEqual(error.issues, [
    { field: "name", code: "minLength", message: "name must have at least 3 characters" },
    { field: "name", code: "pattern", message: "name does not match ^[A-Z]" },
    { field: "tags", code: "type", message: "tags must be a array" },
  ]);
  assert.deepEqual(Object.keys(bad.steps), ["trigger", "validate"]);
  assert.equal((bad.steps.validate as { error: unknown }).error !== undefined, true);

  const missing = await executePlan(plan, { body: {} });
  assert.equal(missing.status, 422);
  assert.deepEqual(
    (missing.body as { error: { issues: Array<{ code: string }> } }).error.issues,
    [{ field: "name", code: "required", message: "name is required" }],
  );
});

test("template grammar resolves every supported path and renders missing values safely", async () => {
  const plan = makePlan(
    [
      step("trigger", "http-trigger", {}, "transform"),
      step("transform", "transform", {
        mapping: {
          nested: "{{body.user.profile.name}}",
          param: "{{params.id}}",
          header: "{{headers.X-TOKEN}}",
          fromStep: "{{steps.trigger.output.method}}",
          row: "{{dataset.users[0]}}",
          city: "{{dataset.users[1].address.city}}",
          plural: "{{datasets.users[0].name}}",
          literal: "literal only",
          embedded: "id={{params.id}} name={{body.user.profile.name}} missing={{body.nope.deep}}",
          missing: "{{body.nope.deep}}",
          nestedLiteral: { deep: "{{dataset.users[0].name}}", plain: "text" },
          list: ["{{params.id}}", "plain"],
        },
      }, "response"),
      step("response", "http-response", {
        status: 200,
        bodyTemplate: "{{steps.transform.output}}",
      }),
    ],
    {
      users: [
        { id: 1, name: "Ada", address: { city: "London" } },
        { id: 2, name: "Grace", address: { city: "Paris" } },
      ],
    },
  );

  const result = await executePlan(plan, {
    headers: { "x-token": "secret" },
    params: { id: "7" },
    body: { user: { profile: { name: "Lin" } } },
  });

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    nested: "Lin",
    param: "7",
    header: "secret",
    fromStep: "POST",
    row: { id: 1, name: "Ada", address: { city: "London" } },
    city: "Paris",
    plural: "Ada",
    literal: "literal only",
    embedded: "id=7 name=Lin missing=",
    missing: undefined,
    nestedLiteral: { deep: "Ada", plain: "text" },
    list: ["7", "plain"],
  });
});

test("database-query supports find, findOne, insert and templated filters without mutating the plan", async () => {
  const plan = makePlan(
    [
      step("trigger", "http-trigger", {}, "find"),
      step("find", "database-query", {
        table: "users",
        operation: "find",
        filter: { name: "{{params.name}}" },
      }, "one"),
      step("one", "database-query", {
        table: "users",
        operation: "findOne",
        filter: { id: 2 },
      }, "none"),
      step("none", "database-query", {
        table: "users",
        operation: "findOne",
        filter: { id: 999 },
      }, "insert"),
      step("insert", "database-query", {
        table: "users",
        operation: "insert",
        data: { id: 3, name: "Lin" },
      }, "response"),
      step("response", "http-response", {
        status: 200,
        bodyTemplate: "{{dataset.users}}",
      }),
    ],
    {
      users: [
        { id: 1, name: "Ada" },
        { id: 2, name: "Grace" },
      ],
    },
  );

  const result = await executePlan(plan, { params: { name: "Ada" } });

  assert.equal(result.status, 200);
  assert.deepEqual(result.steps.find, { output: [{ id: 1, name: "Ada" }] });
  assert.deepEqual(result.steps.one, { output: { id: 2, name: "Grace" } });
  assert.deepEqual(result.steps.none, { output: undefined });
  assert.deepEqual(result.steps.insert, { output: { id: 3, name: "Lin" } });
  assert.deepEqual(result.body, [
    { id: 1, name: "Ada" },
    { id: 2, name: "Grace" },
    { id: 3, name: "Lin" },
  ]);
  assert.deepEqual(plan.datasets.users, [
    { id: 1, name: "Ada" },
    { id: 2, name: "Grace" },
  ]);
  assert.equal(
    (result.steps.none as { error?: unknown }).error,
    undefined,
    "an empty result is not an error and must not stop the chain",
  );
});

test("database-query delegates real SQL to the injected database handler", async () => {
  const plan = makePlan([
    step("trigger", "http-trigger", {}, "query"),
    step("query", "database-query", {
      connectionId: "primary",
      sql: "SELECT * FROM users WHERE name = ?",
      params: ["{{body.name}}"],
    }, "response"),
    step("response", "http-response", { status: 200, bodyTemplate: "{{steps.query.output.rows}}" }),
  ]);
  let received: unknown = null;
  const result = await executePlan(
    plan,
    { body: { name: "Ada" } },
    {
      database: async (request) => {
        received = request;
        return { rows: [{ id: 1, name: "Ada" }], changes: 0 };
      },
    },
  );
  assert.equal(result.status, 200);
  assert.deepEqual(received, {
    connectionId: "primary",
    sql: "SELECT * FROM users WHERE name = ?",
    params: ["Ada"],
  });
  assert.deepEqual(result.body, [{ id: 1, name: "Ada" }]);
});

test("http-request reports network failures and upstream error statuses as structured results", async () => {
  const server = await startServer((_req, res) => {
    res.writeHead(500, { "content-type": "application/json" });
    res.end('{"error":"upstream down"}');
  });
  try {
    const failingFetch = async (): Promise<Response> => {
      throw new Error("socket closed");
    };
    const networkPlan = makePlan([
      step("trigger", "http-trigger", {}, "call"),
      step("call", "http-request", { method: "GET", url: "http://127.0.0.1:1/unused" }, "response"),
      step("response", "http-response", { status: 200, bodyTemplate: "unreachable" }),
    ]);
    const network = await executePlan(networkPlan, {}, {
      fetchImpl: failingFetch as unknown as typeof fetch,
    });
    assert.equal(network.status, 502);
    assert.deepEqual(network.body, {
      error: {
        code: "HTTP_REQUEST_FAILED",
        message: "HTTP request to http://127.0.0.1:1/unused failed",
        detail: "socket closed",
      },
    });
    assert.deepEqual(Object.keys(network.steps), ["trigger", "call"]);
    assert.deepEqual(network.events, [
      { type: "step", nodeId: "trigger" },
      { type: "step.error", nodeId: "call" },
    ]);

    const statusPlan = makePlan([
      step("call", "http-request", { method: "GET", url: `${server.url}/fail` }, "response"),
      step("response", "http-response", { status: 200, bodyTemplate: "unreachable" }),
    ]);
    const upstream = await executePlan(statusPlan, {});
    assert.equal(upstream.status, 502);
    const error = (upstream.body as { error: { code: string; status: number; body: unknown } }).error;
    assert.equal(error.code, "HTTP_REQUEST_FAILED");
    assert.equal(error.status, 500);
    assert.deepEqual(error.body, { error: "upstream down" });
  } finally {
    await server.close();
  }
});

test("identical inputs produce byte-identical results, including events", async () => {
  const plan = makePlan(
    [
      step("trigger", "http-trigger", {}, "transform"),
      step("transform", "transform", { mapping: { id: "{{params.id}}" } }, "response"),
      step("response", "http-response", {
        status: 200,
        headers: { "x-static": "yes" },
        bodyTemplate: "{{steps.transform.output}}",
      }),
    ],
    { users: [{ id: 1 }] },
  );
  const request = { params: { id: "abc" }, body: { name: "Ada" } };

  const first = await executePlan(plan, request);
  const second = await executePlan(plan, request);
  assert.deepEqual(second, first);
  assert.equal(JSON.stringify(second), JSON.stringify(first));
  assert.deepEqual(Object.keys(first).sort(), ["body", "events", "headers", "status", "steps"]);
  assert.equal(first.events.some((event) => "at" in event), false);
});

test("never throws: malformed steps and rules become structured errors", async () => {
  const unknown = await executePlan(
    makePlan([step("weird", "bogus" as WorkflowNodeType, {}, "response"),
      step("response", "http-response", { status: 200, bodyTemplate: "unreachable" })]),
    {},
  );
  assert.equal(unknown.status, 500);
  assert.equal(
    (unknown.body as { error: { code: string } }).error.code,
    "UNKNOWN_NODE_TYPE",
  );

  const badRule = await executePlan(
    makePlan([
      step("validate", "validate", {
        rules: [{ field: "name", type: "string", pattern: "[" }],
      }),
    ]),
    { body: { name: "Ada" } },
  );
  assert.equal(badRule.status, 422);
  assert.deepEqual(
    (badRule.body as { error: { issues: Array<{ code: string }> } }).error.issues,
    [{ field: "name", code: "invalidPattern", message: "name has an invalid pattern rule" }],
  );

  const empty = await executePlan(makePlan([]), {});
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, null);
  assert.deepEqual(empty.events, []);
});

test("validate node enforces a JSON schema on the request body", async () => {
  const plan = makePlan([
    step("trigger", "http-trigger", {}, "validate"),
    step("validate", "validate", {
      schema: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string", minLength: 2 }, age: { type: "integer", minimum: 0 } },
      },
    }, "response"),
    step("response", "http-response", { status: 200, bodyTemplate: "{{steps.validate.output}}" }),
  ]);
  const ok = await executePlan(plan, { body: { name: "Ada", age: 1 } });
  assert.equal(ok.status, 200);
  const bad = await executePlan(plan, { body: { name: "A", age: -1 } });
  assert.equal(bad.status, 422);
  assert.equal((bad.steps.validate as { error?: { code?: string } }).error?.code, "SCHEMA_VALIDATION_FAILED");
});

test("code node delegates to the injected code executor", async () => {
  const plan = makePlan([
    step("trigger", "http-trigger", {}, "code"),
    step("code", "code", { source: "return { total: body.price * 2 }", timeoutMs: 20 }, "response"),
    step("response", "http-response", { status: 200, bodyTemplate: "{{steps.code.output}}" }),
  ]);
  const result = await executePlan(plan, { body: { price: 21 } }, {
    codeExecutor: async ({ source, input }) => {
      assert.equal(source, "return { total: body.price * 2 }");
      return { output: { total: (input.body as { price: number }).price * 2 } };
    },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { total: 42 });
});
