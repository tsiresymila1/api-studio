"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ArrowDown, ArrowUp, LayoutTemplate, Save, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageWidgets } from "@/components/PageWidgets";
import { client, failureMessage } from "@/lib/client";
import { WIDGETS, TEMPLATES, cloneTemplate, createWidget, type Widget, type WidgetType } from "@/lib/widgets";

export default function PageBuilder() {
  const params = useParams<{ workspaceId: string; projectId: string; pageId: string }>();
  const [page, setPage] = useState<{ id: string; name: string; slug: string; config: Record<string, unknown> } | null>(null);
  const [widgets, setWidgets] = useState<Widget[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    void client.pages.get(params.pageId).then((result) => {
      if (!result.ok) { setError(failureMessage(result.error)); return; }
      setPage(result.data);
      const config = result.data.config;
      const stored = config?.widgets;
      setWidgets(Array.isArray(stored) ? (stored as Widget[]) : []);
    });
  }, [params.pageId]);

  const selectedWidget = widgets.find((item) => item.id === selected) ?? null;

  const add = (type: WidgetType, index?: number) => {
    const widget = createWidget(type);
    setWidgets((current) => {
      const next = [...current];
      next.splice(index ?? next.length, 0, widget);
      return next;
    });
    setSelected(widget.id);
  };

  const moveTo = (id: string, index: number) => {
    setWidgets((current) => {
      const from = current.findIndex((item) => item.id === id);
      if (from < 0) return current;
      const next = [...current];
      const [item] = next.splice(from, 1);
      next.splice(from < index ? index - 1 : index, 0, item!);
      return next;
    });
  };

  const handleDrop = (event: React.DragEvent, index: number) => {
    event.preventDefault();
    const type = event.dataTransfer.getData("application/x-widget-type") as WidgetType;
    const id = event.dataTransfer.getData("application/x-widget-id");
    if (type && WIDGETS[type]) add(type, index);
    else if (id) moveTo(id, index);
  };

  const move = (index: number, delta: number) => {
    setWidgets((current) => {
      const next = [...current];
      const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  };

  const updateProp = (key: string, value: unknown) => {
    if (!selected) return;
    setWidgets((current) => current.map((item) =>
      item.id === selected ? { ...item, props: { ...item.props, [key]: value } } : item,
    ));
  };

  const save = async () => {
    if (!page) return;
    const result = await client.pages.update(page.id, { widgets });
    setStatus(result.ok ? "Saved" : failureMessage(result.error));
  };

  const applyTemplate = useCallback((id: string) => {
    const template = TEMPLATES.find((item) => item.id === id);
    if (!template) return;
    setWidgets(cloneTemplate(template));
    setTemplatesOpen(false);
  }, []);

  if (!page) return <main className="mx-auto max-w-3xl p-8"><p className="text-muted-foreground">Loading…</p></main>;

  const categories = ["basic", "data", "custom"] as const;

  return (
    <main className="flex h-screen flex-col bg-muted/20">
      <header className="flex h-14 shrink-0 items-center justify-between border-b bg-background px-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => { window.location.href = `/ws/${params.workspaceId}/project/${params.projectId}/pages`; }}>← Pages</Button>
          <strong className="text-sm">{page.name}</strong>
          <Badge variant="outline">/{page.slug}</Badge>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{status}</span>
          <Button size="sm" variant="outline" onClick={() => setTemplatesOpen(true)}><LayoutTemplate /> Templates</Button>
          <Button size="sm" onClick={() => void save()}><Save /> Save</Button>
        </div>
      </header>
      {error ? <p className="px-4 py-2 text-sm text-destructive">{error}</p> : null}
      <div className="flex min-h-0 flex-1">
        <aside className="w-56 shrink-0 overflow-y-auto border-r bg-background p-3">
          {categories.map((category) => (
            <div key={category} className="mb-4">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{category}</p>
              <div className="flex flex-col gap-1">
                {(Object.entries(WIDGETS) as Array<[WidgetType, (typeof WIDGETS)[WidgetType]]>)
                  .filter(([, definition]) => definition.category === category)
                  .map(([type, definition]) => (
                    <button
                      key={type}
                      draggable
                      onDragStart={(event) => event.dataTransfer.setData("application/x-widget-type", type)}
                      className="cursor-grab rounded-md border px-3 py-2 text-left text-xs hover:bg-muted active:cursor-grabbing"
                      onClick={() => add(type)}
                    >
                      {definition.label}
                    </button>
                  ))}
              </div>
            </div>
          ))}
        </aside>

        <section className="min-w-0 flex-1 overflow-y-auto p-6">
          <div
            className="mx-auto max-w-3xl space-y-3"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => handleDrop(event, widgets.length)}
          >
            {widgets.map((widget, index) => (
              <div
                key={widget.id}
                draggable
                onDragStart={(event) => event.dataTransfer.setData("application/x-widget-id", widget.id)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => { event.stopPropagation(); handleDrop(event, index); }}
                className={`group relative cursor-grab rounded-lg border p-3 transition-colors active:cursor-grabbing ${selected === widget.id ? "border-primary bg-primary/5" : "bg-background hover:border-primary/40"}`}
                onClick={() => setSelected(widget.id)}
              >
                <div className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                  <Button size="icon-xs" variant="ghost" aria-label="Move up" onClick={(event) => { event.stopPropagation(); move(index, -1); }}><ArrowUp /></Button>
                  <Button size="icon-xs" variant="ghost" aria-label="Move down" onClick={(event) => { event.stopPropagation(); move(index, 1); }}><ArrowDown /></Button>
                  <Button size="icon-xs" variant="ghost" aria-label="Remove widget" onClick={(event) => { event.stopPropagation(); setWidgets((current) => current.filter((item) => item.id !== widget.id)); }}><Trash2 /></Button>
                </div>
                <p className="mb-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{WIDGETS[widget.type].label}</p>
                <div className="pointer-events-none">
                  <PageWidgets widgets={[widget]} title={page.name} columns={[]} properties={{}} records={[]} />
                </div>
              </div>
            ))}
            {!widgets.length ? (
              <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
                Choose a template or add widgets from the left.
              </div>
            ) : null}
          </div>
        </section>

        <aside className="w-64 shrink-0 overflow-y-auto border-l bg-background p-3">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Widget settings</CardTitle>
              <CardDescription>{selectedWidget ? WIDGETS[selectedWidget.type].label : "Select a widget"}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {selectedWidget ? WIDGETS[selectedWidget.type].fields.map((field) => (
                <div key={field} className="flex flex-col gap-1">
                  <Label htmlFor={`prop-${field}`}>{field}</Label>
                  <Input
                    id={`prop-${field}`}
                    value={String(selectedWidget.props[field] ?? "")}
                    onChange={(event) => updateProp(field, ["level", "height", "columns", "gap", "limit"].includes(field) ? Number(event.target.value) : event.target.value)}
                  />
                </div>
              )) : null}
            </CardContent>
          </Card>
        </aside>
      </div>

      <Dialog open={templatesOpen} onOpenChange={setTemplatesOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Choose a template</DialogTitle>
            <DialogDescription>Replace the current canvas with a prepared layout.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 md:grid-cols-2">
            {TEMPLATES.map((template) => (
              <button key={template.id} className="rounded-md border p-3 text-left hover:bg-muted" onClick={() => applyTemplate(template.id)}>
                <p className="text-sm font-medium">{template.name}</p>
                <p className="text-xs text-muted-foreground">{template.description}</p>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
