/** Built-in app catalogue. Apps subscribe to lifecycle events when installed. */
export interface MarketApp {
  key: string;
  name: string;
  description: string;
  category: string;
  events: string[];
}

export const MARKET_APPS: MarketApp[] = [
  {
    key: "audit-logger",
    name: "Audit Logger",
    description: "Records every published, executed and retired event in the audit log.",
    category: "Observability",
    events: ["published", "executed", "retired", "deprecated", "promotion"],
  },
  {
    key: "error-alert",
    name: "Error Alerts",
    description: "Emits an alert event whenever an execution returns a server error.",
    category: "Operations",
    events: ["executed"],
  },
  {
    key: "schema-guard",
    name: "Schema Guard",
    description: "Flags executions that fail JSON schema validation.",
    category: "Quality",
    events: ["executed"],
  },
];

export function findApp(key: string): MarketApp | undefined {
  return MARKET_APPS.find((app) => app.key === key);
}
