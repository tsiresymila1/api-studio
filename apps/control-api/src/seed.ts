import { createApp } from "./app.ts";
import { demoDefinition } from "./demo.ts";
import { createStore } from "./store.ts";

async function main(): Promise<void> {
  const store = createStore();
  const app = createApp(store);
  const email = (process.env.SEED_EMAIL || "seed@example.com").trim().toLowerCase();
  const password = process.env.SEED_PASSWORD || "password123";

  const call = (path: string, body?: unknown, token?: string) =>
    app.request(path, {
      method: "POST",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
    });

  try {
    let token = "";
    const registered = await call("/auth/register", { email, password });
    if (registered.ok) {
      token = (await registered.json<{ token: string }>()).token;
    } else {
      const loggedIn = await call("/auth/login", { email, password });
      if (!loggedIn.ok) throw new Error(`Could not authenticate: ${await loggedIn.text()}`);
      token = (await loggedIn.json<{ token: string }>()).token;
    }

    const workspaces = await app.request("/workspaces", {
      headers: { authorization: `Bearer ${token}` },
    });
    const existingWorkspaces = await workspaces.json<Array<{ id: string }>>();
    let workspaceId = existingWorkspaces[0]?.id;
    if (!workspaceId) {
      const created = await call("/workspaces", { name: "Seed workspace" }, token);
      if (!created.ok) throw new Error(`Could not create workspace: ${await created.text()}`);
      workspaceId = (await created.json<{ id: string }>()).id;
    }

    const projectsResponse = await app.request(`/workspaces/${workspaceId}/projects`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const existingProjects = await projectsResponse.json<Array<{ id: string }>>();
    let projectId = existingProjects[0]?.id;
    if (!projectId) {
      const created = await call(
        `/workspaces/${workspaceId}/projects`,
        { name: "Seed project" },
        token,
      );
      if (!created.ok) throw new Error(`Could not create project: ${await created.text()}`);
      projectId = (await created.json<{ id: string }>()).id;
    }

    let created = false;
    if (!store.getApi(demoDefinition.id)) {
      const response = await call(
        "/apis",
        { ...demoDefinition, workspaceId, projectId },
        token,
      );
      if (!response.ok) throw new Error(`Could not create demo API: ${await response.text()}`);
      created = true;
    }

    let published = false;
    if (!store.getActiveVersion(demoDefinition.id)) {
      const response = await call(
        `/apis/${demoDefinition.id}/publish`,
        { workspaceId, projectId },
        token,
      );
      if (!response.ok) throw new Error(`Could not publish demo API: ${await response.text()}`);
      published = true;
    }

    const api = store.getApi(demoDefinition.id)!;
    const plan = store.getPublishedPlan(demoDefinition.id)!;
    console.log(
      JSON.stringify(
        {
          created,
          published,
          api: api.id,
          endpoint: api.endpoints[0].id,
          route: `${api.endpoints[0].method} ${api.endpoints[0].path}`,
          publishedVersion: api.version,
          planId: plan.id,
        },
        null,
        2,
      ),
    );
  } finally {
    store.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
