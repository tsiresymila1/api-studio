"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ["Ctrl", "K"], label: "Open command menu" },
  { keys: ["Ctrl", "S"], label: "Save workflow" },
  { keys: ["Ctrl", "Enter"], label: "Run endpoint test" },
  { keys: ["Ctrl", "Shift", "P"], label: "Publish API" },
  { keys: ["Ctrl", "1"], label: "Endpoints" },
  { keys: ["Ctrl", "2"], label: "Workflows" },
  { keys: ["Ctrl", "3"], label: "Data" },
  { keys: ["Ctrl", "4"], label: "Access" },
  { keys: ["Ctrl", "5"], label: "Monitoring" },
  { keys: ["Ctrl", "D"], label: "Duplicate selected node" },
  { keys: ["Delete"], label: "Delete selected node" },
  { keys: ["Enter"], label: "Configure selected node" },
  { keys: ["?"], label: "Show this help" },
];

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Move faster without leaving the keyboard.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {SHORTCUTS.map((shortcut) => (
            <div key={shortcut.label} className="flex items-center justify-between gap-4 border-b py-2 last:border-0">
              <span className="text-sm">{shortcut.label}</span>
              <span className="flex gap-1">
                {shortcut.keys.map((key) => (
                  <kbd key={key} className="rounded border bg-muted px-2 py-1 text-xs">{key}</kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
