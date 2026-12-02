"use client";

import { useState, type FormEvent } from "react";
import { AlertTriangle, ArrowRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Widget } from "@/lib/widgets";

type Props = {
  widgets: Widget[];
  title: string;
  columns: string[];
  properties: Record<string, { title?: string; type?: string }>;
  records: unknown[];
  onSubmit?: (body: Record<string, unknown>) => Promise<void>;
};

export function PageWidgets({ widgets, title, columns, properties, records, onSubmit }: Props) {
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});

  const submit = async (widget: Widget, event: FormEvent) => {
    event.preventDefault();
    if (!onSubmit) return;
    const body: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(form)) {
      if (value === "") continue;
      const type = properties[key]?.type;
      if (type === "integer" || type === "number") body[key] = Number(value);
      else if (type === "boolean") body[key] = value === "true" || value === "1";
      else body[key] = value;
    }
    await onSubmit(body);
    setForm({});
    void widget;
  };

  const render = (widget: Widget, keyPrefix: string): React.ReactNode => {
    const p = widget.props;
    const key = `${keyPrefix}-${widget.id}`;
    const text = typeof p.text === "string" ? p.text : "";
    switch (widget.type) {
      case "heading": {
        const level = Math.min(Math.max(Number(p.level ?? 2), 1), 6);
        return level === 1 ? <h1 key={key} className="text-3xl font-semibold tracking-tight">{text}</h1>
          : level === 2 ? <h2 key={key} className="text-2xl font-semibold">{text}</h2>
          : level === 3 ? <h3 key={key} className="text-xl font-semibold">{text}</h3>
          : <h4 key={key} className="text-base font-semibold">{text}</h4>;
      }
      case "text":
        return <p key={key} className="text-sm leading-relaxed text-muted-foreground">{text}</p>;
      case "image":
        return p.url ? <img key={key} src={String(p.url)} alt={String(p.alt ?? "")} className="w-full rounded-lg object-cover" /> : null;
      case "button":
        return <Button key={key} onClick={() => { if (typeof p.href === "string" && p.href.startsWith("http")) window.open(p.href, "_blank"); }}>{String(p.label ?? "Button")} <ArrowRight /></Button>;
      case "divider":
        return <hr key={key} className="my-2 border-t" />;
      case "spacer":
        return <div key={key} style={{ height: Number(p.height ?? 24) }} />;
      case "container":
        return (
          <div key={key} className="grid gap-4" style={{ gridTemplateColumns: `repeat(${Math.max(Number(p.columns ?? 2), 1)}, minmax(0, 1fr))`, gap: Number(p.gap ?? 16) }}>
            {(widget.children ?? []).map((child, index) => render(child, `${key}-${index}`))}
          </div>
        );
      case "stats":
        return (
          <Card key={key}>
            <CardContent className="p-5">
              <p className="text-3xl font-semibold tabular-nums">{records.length}</p>
              <p className="text-xs text-muted-foreground">{String(p.label ?? title)}</p>
            </CardContent>
          </Card>
        );
      case "list": {
        const limit = Math.max(Number(p.limit ?? 10), 1);
        const filtered = query
          ? records.filter((record) => JSON.stringify(record).toLowerCase().includes(query.toLowerCase()))
          : records;
        return (
          <Card key={key}>
            <CardContent className="flex flex-col gap-3 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">{String(p.title ?? title)}</p>
                {p.searchable ? <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search…" className="max-w-48" /> : null}
              </div>
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader><TableRow>{columns.map((column) => <TableHead key={column}>{properties[column]?.title ?? column}</TableHead>)}</TableRow></TableHeader>
                  <TableBody>
                    {filtered.slice(0, limit).map((record, index) => (
                      <TableRow key={index}>
                        {columns.map((column) => {
                          const value = record && typeof record === "object" ? (record as Record<string, unknown>)[column] : undefined;
                          return <TableCell key={column}>{String(value ?? "—")}</TableCell>;
                        })}
                      </TableRow>
                    ))}
                    {!filtered.length ? <TableRow><TableCell colSpan={columns.length} className="text-muted-foreground">No records yet.</TableCell></TableRow> : null}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        );
      }
      case "form":
        return (
          <Card key={key}>
            <CardContent className="p-4">
              <form onSubmit={(event) => void submit(widget, event)} className="grid gap-3 md:grid-cols-2">
                {columns.map((column) => (
                  <div key={column} className="flex flex-col gap-1">
                    <Label htmlFor={`${key}-${column}`}>{properties[column]?.title ?? column}</Label>
                    <Input id={`${key}-${column}`} value={form[column] ?? ""} onChange={(event) => setForm((current) => ({ ...current, [column]: event.target.value }))} />
                  </div>
                ))}
                <div className="md:col-span-2">
                  <Button type="submit" disabled={!onSubmit}>{String(p.submitLabel ?? "Submit")}</Button>
                </div>
              </form>
            </CardContent>
          </Card>
        );
      case "alert":
        return (
          <div key={key} className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle size={15} /> {text}
          </div>
        );
      case "embed":
        return p.url ? <iframe key={key} src={String(p.url)} title="Embedded content" className="w-full rounded-lg border" style={{ height: Number(p.height ?? 320) }} /> : null;
      default:
        return null;
    }
  };

  return <div className="flex flex-col gap-4">{widgets.map((widget, index) => render(widget, `root-${index}`))}</div>;
}
