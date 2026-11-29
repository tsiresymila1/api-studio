import type { ApiDefinition } from "api-ir";

/** Demo API: trigger -> validate -> transform -> response. */
export const demoDefinition: ApiDefinition = {
  id: "demo",
  name: "Demo API",
  version: "1.0.0",
  basePath: "/",
  endpoints: [
    {
      id: "hello",
      name: "Hello",
      method: "POST",
      path: "/hello",
      workflow: {
        nodes: [
          {
            id: "trigger",
            type: "http-trigger",
            position: { x: 0, y: 0 },
            config: { method: "POST", path: "/hello" },
          },
          {
            id: "validate",
            type: "validate",
            position: { x: 220, y: 0 },
            config: {
              rules: [{ field: "name", required: true, type: "string" }],
            },
          },
          {
            id: "transform",
            type: "transform",
            position: { x: 440, y: 0 },
            config: { mapping: { greeting: "Hello {{body.name}}" } },
          },
          {
            id: "response",
            type: "http-response",
            position: { x: 660, y: 0 },
            config: {
              status: 200,
              bodyTemplate: "{{steps.transform.output}}",
            },
          },
        ],
        edges: [
          { id: "e1", source: "trigger", target: "validate", sourceHandle: "next", targetHandle: "in" },
          { id: "e2", source: "validate", target: "transform", sourceHandle: "next", targetHandle: "in" },
          { id: "e3", source: "transform", target: "response", sourceHandle: "next", targetHandle: "in" },
        ],
      },
    },
  ],
};
