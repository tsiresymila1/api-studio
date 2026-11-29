"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Package, Store } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { client, failureMessage } from "@/lib/client";
import { useConfirm } from "./confirm-dialog";

type MarketApp = {
  key: string;
  name: string;
  description: string;
  category: string;
  events: string[];
  installed: boolean;
};

export function MarketplaceSection({ workspaceId }: { workspaceId: string | null }) {
  const confirm = useConfirm();
  const [apps, setApps] = useState<MarketApp[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const result = await client.marketplace.list(workspaceId ?? undefined);
    if (result.ok) setApps(result.data.apps);
    else setError(failureMessage(result.error));
  }, [workspaceId]);

  useEffect(() => { void load(); }, [load]);

  const toggle = (app: MarketApp) => {
    if (!workspaceId) return;
    if (app.installed) {
      void confirm({
        title: `Uninstall ${app.name}?`,
        description: "Its event handlers will stop running immediately.",
        confirmLabel: "Uninstall",
        destructive: true,
      }).then((ok) => ok ? client.marketplace.uninstall(app.key, workspaceId).then(() => load()) : undefined);
      return;
    }
    void client.marketplace.install(app.key, workspaceId).then((result) => {
      if (result.ok) void load();
      else setError(failureMessage(result.error));
    });
  };

  return (
    <div className="admin-scroll-area h-full">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold"><Store /> Marketplace</h2>
          <p className="text-sm text-muted-foreground">
            Install apps to extend this workspace with event-driven behaviours.
          </p>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {apps.map((app) => (
            <Card key={app.key}>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Package size={15} /> {app.name}
                  {app.installed ? <Badge className="badge-live ml-auto">installed</Badge> : null}
                </CardTitle>
                <CardDescription>{app.category}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">{app.description}</p>
                <p className="text-[11px] text-muted-foreground">Events: {app.events.join(", ")}</p>
                <Button size="sm" variant={app.installed ? "outline" : "default"} onClick={() => toggle(app)}>
                  {app.installed ? <><Check /> Installed — uninstall</> : "Install"}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
